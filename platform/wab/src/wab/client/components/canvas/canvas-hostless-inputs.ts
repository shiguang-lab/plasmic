import { isManagedLibrary, needsCanvasRuntime, type HostLessPackageRequest } from "@/wab/client/components/studio/studio-bundles";
import type { ModelFieldStore } from "@/wab/client/studio-ctx/model-snapshots";
import type { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import { assert } from "@/wab/shared/common";
import { tryExtractJson } from "@/wab/shared/core/exprs";
import { codeUsesGlobalObjects } from "@/wab/shared/eval/expression-parser";
import { meta } from "@/wab/shared/model/classes-metas";
import { instUtil } from "@/wab/shared/model/InstUtil";
import { isKnownCodeComponentMeta, isKnownComponent, isKnownCustomCode, isKnownNodeMarker, isKnownTplComponent, isKnownTplRef, type ArenaFrame, type Component, type ObjInst, type ProjectDependency, type Site, type TplNode } from "@/wab/shared/model/classes";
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
    const queue: ProjectDependency[] = read(root, "projectDependencies").map((ref) => models.resolve(ref));
    const queued = new Set(queue.map((dependency) => read(dependency, "projectId")));
    for (let index = 0; index < queue.length; index++) {
      const dependency = queue[index];
      const site = models.resolve(read(dependency, "site"));
      const info = read(site, "hostLessPackageInfo");
      const name = info ? read(models.resolve(info), "name") : undefined;
      if (name && info) {
        packageDeps.set(name, read(models.resolve(info), "deps"));
        if (read(site, "components").some((ref) => used.has(models.resolve(ref)))) { requiredNames.add(name); }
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
      [...used].some((component) => read(component, "name") === "plasmic-material-ui-m-icon");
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
        if (request.name === "material-ui" && !usesMaterialUiIcon) {
          return Object.freeze({ ...request, canvasSlim: true });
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
