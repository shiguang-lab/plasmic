import { isManagedLibrary, needsCanvasRuntime, type HostLessPackageRequest } from "@/wab/client/components/studio/studio-bundles";
import type { ModelFieldStore } from "@/wab/client/studio-ctx/model-snapshots";
import type { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import { assert } from "@/wab/shared/common";
import { isBaseVariant } from "@/wab/shared/Variants";
import { tryExtractJson } from "@/wab/shared/core/exprs";
import { codeUsesGlobalObjects } from "@/wab/shared/eval/expression-parser";
import { meta } from "@/wab/shared/model/classes-metas";
import { instUtil } from "@/wab/shared/model/InstUtil";
import { isKnownCodeComponentMeta, isKnownComponent, isKnownCustomCode, isKnownNodeMarker, isKnownTemplatedString, isKnownTplComponent, isKnownTplRef, type ArenaFrame, type Component, type ObjInst, type ProjectDependency, type Site, type TplNode } from "@/wab/shared/model/classes";
import { isStrongRefField, type Type } from "@/wab/shared/model/model-meta";
import { isEqual } from "lodash";

export function usesNonBuiltinAntd6Locale(site: Site | undefined): boolean {
  if (!site) {
    return false;
  }
  for (const tpl of site.globalContexts) {
    if (!isKnownTplComponent(tpl) || tpl.component.name !== "plasmic-antd6-config-provider") {
      continue;
    }
    for (const vsetting of tpl.vsettings) {
      for (const arg of vsetting.args) {
        if (arg.param.variable.name === "locale") {
          const val = tryExtractJson(arg.expr);
          if (val !== null && val !== "en_US" && val !== "zh_CN") {
            return true;
          }
        }
      }
    }
  }
  return false;
}

export const ANTD_ICON_COMPONENT_PREFIX = "plasmic-antd-icon-";

/**
 * Collects the exact Ant Design icon export names referenced across a Site
 * (for PreviewFrame). Returns `undefined` when dynamic/opaque code is present
 * or any icon component name does not match the official prefix, signalling
 * that the full icon library should be loaded instead.
 */
export function collectAntdIconsInSite(site: Site | undefined): readonly string[] | undefined {
  if (!site) {
    return undefined;
  }
  const noop = () => undefined;
  if (site.customFunctions.length || site.codeLibraries.length) {
    return undefined;
  }
  const antdIconComponents = new Set<Component>();
  const queue: ProjectDependency[] = [...site.projectDependencies];
  const queued = new Set(queue.map((dep) => dep.projectId));
  for (let i = 0; i < queue.length; i++) {
    const depSite = queue[i].site;
    if (depSite.customFunctions.length || depSite.codeLibraries.length) {
      return undefined;
    }
    if (depSite.hostLessPackageInfo?.name === "antd-icons") {
      for (const comp of depSite.components) {
        antdIconComponents.add(comp);
      }
    }
    for (const child of depSite.projectDependencies) {
      if (!queued.has(child.projectId)) {
        queued.add(child.projectId);
        queue.push(child);
      }
    }
  }
  if (antdIconComponents.size === 0) {
    return undefined;
  }
  const names = new Set<string>();
  const roots: TplNode[] = [
    ...site.globalContexts,
    ...site.components.map((component) => component.tplTree),
  ];
  for (const tpl of roots) {
    const refs = canvasReferences(tpl, noop);
    if (refs.opaque) {
      return undefined;
    }
    for (const comp of refs.components) {
      if (antdIconComponents.has(comp)) {
        if (!comp.name.startsWith(ANTD_ICON_COMPONENT_PREFIX)) {
          return undefined;
        }
        names.add(comp.name.slice(ANTD_ICON_COMPONENT_PREFIX.length));
      }
    }
  }
  return Object.freeze([...names].sort());
}

export const MATERIAL_UI_ICON_COMPONENT_NAME = "plasmic-material-ui-m-icon";

function collectMuiIconNamesFromRoot(
  root: TplNode,
  readIconNames: (tpl: ObjInst) => readonly string[] | undefined,
  muiIconComponents: Set<Component>,
  visited: Set<ObjInst>,
  names: Set<string>,
  readTplTree: (component: Component) => TplNode = (component) => component.tplTree,
): boolean {
  const visit = (value: unknown): boolean => {
    if (instUtil.isObjInst(value)) {
      if (visited.has(value)) {
        return true;
      }
      visited.add(value);
      if (isKnownTplComponent(value) && muiIconComponents.has(value.component)) {
        const iconNames = readIconNames(value);
        if (iconNames === undefined) {
          return false;
        }
        for (const iconName of iconNames) {
          names.add(iconName);
        }
      }
      if (isKnownComponent(value) && !visit(readTplTree(value))) {
        return false;
      }
      for (const entry of instUtil.allInstFields(value)) {
        const target = Reflect.get(value, entry.name);
        if (
          isStrongRefField(entry) && containsModelReference(entry.type) ||
          entry.name !== "page" && (containsComponentReference(entry.type) || isKnownComponent(target) || Array.isArray(target) && target.some(isKnownComponent)) ||
          (isKnownTplRef(value) || isKnownNodeMarker(value)) && entry.name === "tpl"
        ) {
          if (!visit(target)) {
            return false;
          }
        }
      }
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (!visit(item)) {
          return false;
        }
      }
    } else if (value && typeof value === "object") {
      for (const item of Object.values(value)) {
        if (!visit(item)) {
          return false;
        }
      }
    }
    return true;
  };
  return visit(root);
}

/**
 * Collects exact static `MIcon` export names referenced across a Site (for
 * PreviewFrame). Returns `[]` when no `MIcon` is used (avoiding fetching the
 * icons JSON completely), sorted icon names when all `name` props are static
 * strings, or `undefined` when dynamic/opaque code requires all icons.
 */
export function collectMuiIconsInSite(site: Site | undefined): readonly string[] | undefined {
  if (!site) {
    return undefined;
  }
  const noop = () => undefined;
  if (site.customFunctions.length || site.codeLibraries.length) {
    return undefined;
  }
  const muiIconComponents = new Set<Component>();
  const queue: ProjectDependency[] = [...site.projectDependencies];
  const queued = new Set(queue.map((dep) => dep.projectId));
  for (let i = 0; i < queue.length; i++) {
    const depSite = queue[i].site;
    if (depSite.customFunctions.length || depSite.codeLibraries.length) {
      return undefined;
    }
    for (const comp of depSite.components) {
      if (comp.name === MATERIAL_UI_ICON_COMPONENT_NAME) {
        muiIconComponents.add(comp);
      }
    }
    for (const child of depSite.projectDependencies) {
      if (!queued.has(child.projectId)) {
        queued.add(child.projectId);
        queue.push(child);
      }
    }
  }
  if (muiIconComponents.size === 0) {
    return Object.freeze([]);
  }
  const readIconNames = (tpl: ObjInst): readonly string[] | undefined => {
    if (!isKnownTplComponent(tpl)) {
      return undefined;
    }
    const found: string[] = [];
    let hasBaseName = false;
    for (const vsetting of tpl.vsettings) {
      const isBase = vsetting.variants.length === 0 || isBaseVariant(vsetting.variants);
      for (const arg of vsetting.args) {
        if (arg.param.variable.name === "name") {
          const val = tryExtractJson(arg.expr);
          if (typeof val !== "string") {
            return undefined;
          }
          if (isBase) {
            hasBaseName = true;
          }
          found.push(val);
        }
      }
    }
    if (!hasBaseName) {
      found.push("Search");
    }
    return found;
  };
  const names = new Set<string>();
  const visited = new Set<ObjInst>();
  for (const tpl of site.globalContexts) {
    if (canvasReferences(tpl, noop).opaque) {
      return undefined;
    }
    if (!collectMuiIconNamesFromRoot(tpl, readIconNames, muiIconComponents, visited, names)) {
      return undefined;
    }
  }
  for (const component of site.components) {
    if (canvasReferences(component.tplTree, noop).opaque) {
      return undefined;
    }
    if (!collectMuiIconNamesFromRoot(component.tplTree, readIconNames, muiIconComponents, visited, names)) {
      return undefined;
    }
  }
  return Object.freeze([...names].sort());
}

export function usesMaterialUiIconInSite(site: Site | undefined): boolean {
  if (!site) {
    return false;
  }
  const noop = () => undefined;
  if (site.customFunctions.length || site.codeLibraries.length) {
    return true;
  }
  const queue: ProjectDependency[] = [...site.projectDependencies];
  const queued = new Set(queue.map((dep) => dep.projectId));
  for (let i = 0; i < queue.length; i++) {
    const depSite = queue[i].site;
    if (depSite.customFunctions.length || depSite.codeLibraries.length) {
      return true;
    }
    for (const child of depSite.projectDependencies) {
      if (!queued.has(child.projectId)) {
        queued.add(child.projectId);
        queue.push(child);
      }
    }
  }
  for (const tpl of site.globalContexts) {
    const refs = canvasReferences(tpl, noop);
    if (refs.opaque) {
      return true;
    }
    for (const comp of refs.components) {
      if (comp.name === "plasmic-material-ui-m-icon") {
        return true;
      }
    }
  }
  for (const component of site.components) {
    const refs = canvasReferences(component.tplTree, noop);
    if (refs.opaque) {
      return true;
    }
    for (const comp of refs.components) {
      if (comp.name === "plasmic-material-ui-m-icon") {
        return true;
      }
    }
  }
  return false;
}

/**
 * Checks whether an artboard needs the Ant Design 6 / native canvas runtime
 * (`sub/build/client.js` + `antd6-runtime.js`) before writing its iframe HTML.
 * Uses the exact same static reference rules as `CanvasHostlessInputs` so
 * artboards that only use non-Antd components (e.g. mobile, pure HTML, MUI)
 * can boot with the lightweight `client-lite` bundle without affecting Antd6 artboards.
 */
export function frameNeedsCanvasRuntime(studio: Pick<StudioCtx, "site">, frame: ArenaFrame): boolean {
  const root = studio.site;
  if (root.hostLessPackageInfo?.name) {
    return true;
  }
  const components = new Set<Component>();
  let loadAll = !!root.customFunctions.length || !!root.codeLibraries.length;
  const noop = () => undefined;
  for (const tpl of [frame.container, ...root.globalContexts]) {
    const refs = canvasReferences(tpl, noop);
    refs.components.forEach((component) => components.add(component));
    loadAll ||= refs.opaque;
  }
  const availableNames = new Set<string>();
  const requiredNames = new Set<string>();
  const packageDeps = new Map<string, readonly string[]>();
  const queue: ProjectDependency[] = [...root.projectDependencies];
  const queued = new Set(queue.map((dependency) => dependency.projectId));
  for (let index = 0; index < queue.length; index++) {
    const site = queue[index].site;
    const info = site.hostLessPackageInfo;
    const name = info?.name;
    if (name && info) {
      availableNames.add(name);
      packageDeps.set(name, info.deps);
      if (site.components.some((component) => components.has(component))) {
        requiredNames.add(name);
      }
    }
    loadAll ||= !!site.customFunctions.length || !!site.codeLibraries.length;
    for (const child of site.projectDependencies) {
      if (!queued.has(child.projectId)) {
        queued.add(child.projectId);
        queue.push(child);
      }
    }
  }
  if (loadAll) {
    for (const name of availableNames) {
      if (needsCanvasRuntime(name)) {
        return true;
      }
    }
    return false;
  }
  for (const name of requiredNames) {
    if (needsCanvasRuntime(name)) {
      return true;
    }
    for (const dependency of packageDeps.get(name) ?? []) {
      requiredNames.add(dependency);
    }
  }
  return false;
}

const referenceTypes = new WeakMap<Type, boolean>();
function containsModelReference(type: Type): boolean {
  let result = referenceTypes.get(type);
  if (result === undefined) {
    result = !!meta.clsByName[type.type] || type.params.some((param) => typeof param !== "string" && containsModelReference(param));
    referenceTypes.set(type, result);
  }
  return result;
}
function containsComponentReference(type: Type): boolean {
  return type.type === "Component" || type.params.some((param) => typeof param !== "string" && containsComponentReference(param));
}

// Walk owned references and explicit component/node contracts. Scalar labels,
// CSS and geometry do not affect the required component packages.
function canvasReferences(root: TplNode, field: (model: ObjInst, key: string) => void) {
  const components = new Set<Component>(), visited = new Set<ObjInst>();
  let opaque = false;
  const visit = (value: unknown) => {
    if (instUtil.isObjInst(value)) {
      if (visited.has(value)) { return; } visited.add(value);
      if (isKnownComponent(value)) { components.add(value); }
      if (isKnownCodeComponentMeta(value)) { field(value, "isHostLess"); opaque ||= !value.isHostLess; }
      if (isKnownCustomCode(value)) { field(value, "code"); if (!opaque && codeUsesGlobalObjects(value.code)) { opaque = true; } }
      for (const entry of instUtil.allInstFields(value)) {
        const target = Reflect.get(value, entry.name);
        if (isStrongRefField(entry) && containsModelReference(entry.type) ||
          entry.name !== "page" && (containsComponentReference(entry.type) || isKnownComponent(target) || Array.isArray(target) && target.some(isKnownComponent)) ||
          (isKnownTplRef(value) || isKnownNodeMarker(value)) && entry.name === "tpl") {
          field(value, entry.name); visit(target);
        }
      }
    } else if (Array.isArray(value)) { value.forEach(visit); }
    else if (value && typeof value === "object") { Object.values(value).forEach(visit); }
  };
  visit(root); return { components, opaque };
}

/** Captures the exact used package releases at the completed model transaction. */
export class CanvasHostlessInputs {
  private readonly fields = new Map<ModelFieldStore<unknown>, () => void>();
  private requests: readonly HostLessPackageRequest[] = Object.freeze([]);
  private dirty = true;
  private graphDirty = true;
  private readonly graphFields = new Map<ModelFieldStore<unknown>, () => void>();
  private referenced: { components: Set<Component>; opaque: boolean } = { components: new Set(), opaque: false };
  private disposed = false;
  private readonly stopCommits: () => void;

  constructor(private readonly studio: StudioCtx, private readonly changed: (requests: readonly HostLessPackageRequest[]) => void, private readonly frame?: ArenaFrame) {
    this.stopCommits = studio.subscribeModelChanges((event) => {
      if (event.type === "site-replaced") { this.dispose(); }
      else if (this.dirty) { this.capture(); }
    });
    this.capture();
  }

  private capture() {
    if (this.disposed) { return; }
    this.dirty = false;
    const models = this.studio.modelSnapshots;
    const fields = new Set<ModelFieldStore<unknown>>();
    const read = <T extends ObjInst, Key extends Exclude<keyof T, "uid"> & string>(model: T, key: Key) => {
      const field = models.field(model, key); fields.add(field); return field.getState();
    };
    const root = this.studio.site;
    if (this.frame && this.graphDirty) {
      const graphFields = new Set<ModelFieldStore<unknown>>();
      const field = (model: ObjInst, key: string) => { graphFields.add(models.declaredField(model, key)); };
      field(this.frame, "container"); field(root, "globalContexts");
      const components = new Set<Component>(); let opaque = false;
      for (const tpl of [this.frame.container, ...root.globalContexts]) {
        const refs = canvasReferences(tpl, field);
        refs.components.forEach((component) => components.add(component)); opaque ||= refs.opaque;
      }
      this.referenced = { components, opaque }; this.graphDirty = false;
      for (const [store, stop] of this.graphFields) { if (!graphFields.has(store)) { stop(); this.graphFields.delete(store); } }
      for (const store of graphFields) {
        if (!this.graphFields.has(store)) { this.graphFields.set(store, models.subscribePreparedField(store, () => { this.graphDirty = this.dirty = true; })); }
      }
    }
    const used = this.referenced.components;
    let loadAll = !this.frame || this.referenced.opaque;
    const requiredNames = new Set<string>();
    const packageDeps = new Map<string, readonly string[]>();
    // Registered functions and JS libraries can return components without a
    // model reference. Keep the complete registry whenever such code is present.
    loadAll ||= !!read(root, "customFunctions").length || !!read(root, "codeLibraries").length;
    const rootInfo = read(root, "hostLessPackageInfo");
    const author = rootInfo ? read(models.resolve(rootInfo), "name") : undefined;
    const globalContexts = read(root, "globalContexts");
    let nonBuiltinAntd6Locale = false;
    for (const ctxRef of globalContexts) {
      const ctx = models.resolve(ctxRef);
      if (!isKnownTplComponent(ctx) || read(models.resolve(read(ctx, "component")), "name") !== "plasmic-antd6-config-provider") {
        continue;
      }
      for (const vsRef of read(ctx, "vsettings")) {
        const vs = models.resolve(vsRef);
        for (const argRef of read(vs, "args")) {
          const arg = models.resolve(argRef);
          const param = models.resolve(read(arg, "param"));
          if (read(models.resolve(read(param, "variable")), "name") === "locale") {
            const expr = models.resolve(read(arg, "expr"));
            if (isKnownCustomCode(expr)) { read(expr, "code"); }
            const val = tryExtractJson(expr);
            if (val !== null && val !== "en_US" && val !== "zh_CN") {
              nonBuiltinAntd6Locale = true;
            }
          }
        }
      }
    }
    const next: HostLessPackageRequest[] = author ? [Object.freeze({ name: author, identity: author, authoring: true })] : [];
    const names = new Set(author ? [author] : []);
    const antdIconNames = new Set<string>();
    let antdIconNamesUnknown = false;
    const queue: ProjectDependency[] = read(root, "projectDependencies").map((ref) => models.resolve(ref));
    const queued = new Set(queue.map((dependency) => read(dependency, "projectId")));
    for (let index = 0; index < queue.length; index++) {
      const dependency = queue[index];
      const site = models.resolve(read(dependency, "site"));
      const info = read(site, "hostLessPackageInfo");
      const name = info ? read(models.resolve(info), "name") : undefined;
      if (name && info) {
        packageDeps.set(name, read(models.resolve(info), "deps"));
        const siteComponents = read(site, "components");
        if (name === "antd-icons") {
          for (const ref of siteComponents) {
            const comp = models.resolve(ref);
            if (used.has(comp)) {
              requiredNames.add(name);
              const compName = read(comp, "name");
              if (compName.startsWith(ANTD_ICON_COMPONENT_PREFIX)) {
                antdIconNames.add(compName.slice(ANTD_ICON_COMPONENT_PREFIX.length));
              } else {
                antdIconNamesUnknown = true;
              }
            }
          }
        } else if (siteComponents.some((ref) => used.has(models.resolve(ref)))) {
          requiredNames.add(name);
        }
      }
      loadAll ||= !!read(site, "customFunctions").length || !!read(site, "codeLibraries").length;
      if (name && !names.has(name)) {
        names.add(name);
        if (isManagedLibrary(name)) {
          const pkgId = read(dependency, "pkgId"), version = read(dependency, "version");
          assert(pkgId && version, `Missing exact component library dependency for ${name}`);
          next.push(Object.freeze({ name, identity: `${name}@${pkgId}:${version}`, release: Object.freeze({ pkgId, version }) }));
        } else {
          next.push(Object.freeze({ name, identity: name }));
        }
      }
      for (const ref of read(site, "projectDependencies")) {
        const child = models.resolve(ref), id = read(child, "projectId");
        if (!queued.has(id)) { queued.add(id); queue.push(child); }
      }
    }
    const usesMaterialUiIcon =
      loadAll ||
      [...used].some((component) => read(component, "name") === MATERIAL_UI_ICON_COMPONENT_NAME);
    let muiIconNames: readonly string[] | undefined;
    if (!loadAll && !author) {
      if (!usesMaterialUiIcon) {
        muiIconNames = Object.freeze([]);
      } else {
        const muiIconComponents = new Set(
          [...used].filter((component) => read(component, "name") === MATERIAL_UI_ICON_COMPONENT_NAME),
        );
        const readMuiNames = (tpl: ObjInst): readonly string[] | undefined => {
          if (!isKnownTplComponent(tpl)) {
            return undefined;
          }
          const found: string[] = [];
          let hasBaseName = false;
          for (const vsRef of read(tpl, "vsettings")) {
            const vs = models.resolve(vsRef);
            const variants = read(vs, "variants").map((vRef) => models.resolve(vRef));
            const isBase = variants.length === 0 || isBaseVariant(variants);
            for (const argRef of read(vs, "args")) {
              const arg = models.resolve(argRef);
              const param = models.resolve(read(arg, "param"));
              if (read(models.resolve(read(param, "variable")), "name") === "name") {
                const expr = models.resolve(read(arg, "expr"));
                if (isKnownCustomCode(expr)) {
                  read(expr, "code");
                } else if (isKnownTemplatedString(expr)) {
                  read(expr, "text");
                }
                const val = tryExtractJson(expr);
                if (typeof val !== "string") {
                  return undefined;
                }
                if (isBase) {
                  hasBaseName = true;
                }
                found.push(val);
              }
            }
          }
          if (!hasBaseName) {
            found.push("Search");
          }
          return found;
        };
        const collected = new Set<string>();
        const visited = new Set<ObjInst>();
        const roots = this.frame ? [this.frame.container, ...globalContexts.map((r) => models.resolve(r))] : [];
        const allStatic = roots.every((tpl) =>
          collectMuiIconNamesFromRoot(
            tpl,
            readMuiNames,
            muiIconComponents,
            visited,
            collected,
            (component) => models.resolve(read(component, "tplTree")),
          ),
        );
        if (allStatic) {
          muiIconNames = Object.freeze([...collected].sort());
        }
      }
    }
    for (const [field, stop] of this.fields) {
      if (!fields.has(field)) { stop(); this.fields.delete(field); }
    }
    for (const field of fields) {
      if (!this.fields.has(field)) { this.fields.set(field, models.subscribePreparedField(field, () => { this.dirty = true; })); }
    }
    for (const name of requiredNames) {
      for (const dependency of packageDeps.get(name) ?? []) { requiredNames.add(dependency); }
    }
    const selected = (loadAll || author ? next : next.filter((request) => requiredNames.has(request.name)))
      .map((request) => {
        if (request.authoring || request.release) {
          return request;
        }
        if (request.name === "antd6" && !nonBuiltinAntd6Locale) {
          return Object.freeze({ ...request, canvasSlim: true });
        }
        if (request.name === "material-ui" && muiIconNames !== undefined) {
          return Object.freeze({ ...request, iconNames: muiIconNames });
        }
        if (
          request.name === "antd-icons" &&
          !loadAll &&
          !author &&
          !antdIconNamesUnknown
        ) {
          return Object.freeze({
            ...request,
            iconNames: Object.freeze([...antdIconNames].sort()),
          });
        }
        return request;
      });
    if (!isEqual(selected, this.requests)) {
      this.requests = Object.freeze(selected);
      this.changed(this.requests);
    }
  }

  dispose() {
    if (this.disposed) { return; }
    this.disposed = true;
    this.stopCommits();
    this.fields.forEach((stop) => stop()); this.fields.clear();
    this.graphFields.forEach((stop) => stop()); this.graphFields.clear();
    this.referenced.components.clear();
    this.requests = Object.freeze([]);
  }
}
