/** @vitest-environment node */
import { TEST_GLOBAL_VARIANT } from "@/wab/__testonly__/tpls";
import { Bundler, FastBundler, checkBundleFields } from "@/wab/shared/bundler";
import { jsonClone, mkUuid } from "@/wab/shared/common";
import { ComponentType, mkComponent } from "@/wab/shared/core/components";
import { jsonLit } from "@/wab/shared/core/exprs";
import { mkParam } from "@/wab/shared/core/lang";
import { mkTplComponentX, mkTplTagX } from "@/wab/shared/core/tpls";
import { instUtil } from "@/wab/shared/model/InstUtil";
import {
  TplTag,
  ensureKnownArena,
  ensureKnownComponent,
  ensureKnownTplComponent,
  ensureKnownTplTag,
} from "@/wab/shared/model/classes";
import { meta, modelSchemaHash } from "@/wab/shared/model/classes-metas";
import {
  clientSupportsWireProtocol2,
  getBundleSchemaHash,
  preserveFieldsAddedAfter261,
  projectBundleForLegacy261,
  supportsExportSettings,
} from "@/wab/shared/model/bundle-schema";
import { BaseRuntime } from "@/wab/shared/model/model-meta";
import { typeFactory } from "@/wab/shared/model/model-util";

// Equality comparator that uses class metadata to guide its crawling
export class Comparator {
  _rt: BaseRuntime;
  constructor(rt = meta) {
    this._rt = rt;
  }
  deepEq(x, y) {
    return instUtil.deepEquals(x, y);
  }
}

describe("bundler", () => {
  it("opens and re-saves an arena without metadata on a legacy server", () => {
    const uuid = mkUuid();
    const record = { __type: "Arena", name: "健身", children: [] };
    const legacy = {
      root: "a",
      map: { a: record },
      deps: [],
      version: "258-add-page-href-encode",
    };
    const bundler = new FastBundler();
    // Exact legacy wire schema matching bridges 262 <-> 261 only.
    expect(getBundleSchemaHash(legacy.version)).toBe(modelSchemaHash);
    expect(getBundleSchemaHash("258-unknown")).toBe(modelSchemaHash);
    expect(getBundleSchemaHash("259-add-arena-metadata")).toBe(modelSchemaHash);
    expect(getBundleSchemaHash("260-add-arena-frame-size-modes")).toBe(modelSchemaHash);
    expect(getBundleSchemaHash("261-add-arena-frame-source-frame")).toBe(-1060402839);
    expect(getBundleSchemaHash("262-add-export-settings")).toBe(modelSchemaHash);
    expect(supportsExportSettings("261-add-arena-frame-source-frame")).toBe(false);
    expect(supportsExportSettings("262-add-export-settings")).toBe(true);
    checkBundleFields(legacy);
    const arena = ensureKnownArena(
      bundler.unbundleAndRecomputeParents(legacy, uuid),
    );
    arena.name = "训练";
    const renamed = { ...record, name: "训练" };
    expect(
      bundler.fastBundle(arena, uuid, [{ inst: arena, field: "name" }]).map.a,
    ).toEqual(renamed);
    expect(bundler.bundle(arena, uuid, legacy.version).map.a).toEqual(renamed);

    const version = "259-add-arena-metadata";
    const current = bundler.bundle(arena, uuid, version);
    expect(current.map.a.metadata).toBeNull();
    arena.metadata = { description: "力量训练与瑜伽", category: "训练" };
    const saved = bundler.bundle(arena, uuid, version);
    const reader = new Bundler();
    const reopened = ensureKnownArena(reader.unbundle(saved, uuid));
    reader.unbundlePartial({ ...legacy, map: { a: renamed } }, uuid);
    expect(reopened.metadata).toEqual(arena.metadata);
    expect(saved.map.a).not.toHaveProperty("description");

    const invalid = {
      ...legacy,
      map: { a: { __type: "Arena", children: [] } },
    };
    expect(() => checkBundleFields(invalid)).toThrow("- name");
    expect(() => new Bundler().unbundle(invalid, uuid)).toThrow("- name");
    expect(() =>
      checkBundleFields({ ...legacy, map: { a: { ...record, typo: true } } }),
    ).toThrow("+ typo");
  });

  it("strips exportSettings when bundling for server version 261 and keeps it for 262", () => {
    const uuid = mkUuid();
    const tpl = mkTplTagX("div");
    tpl.exportSettings = JSON.stringify([{ id: "e1", format: "png" }]);
    const bundler = new FastBundler();
    const legacyBundle = bundler.bundle(
      tpl,
      uuid,
      "261-add-arena-frame-source-frame",
    );
    expect(legacyBundle.map[legacyBundle.root]).not.toHaveProperty(
      "exportSettings",
    );
    const currentBundle = bundler.bundle(tpl, uuid, "262-add-export-settings");
    expect(currentBundle.map[currentBundle.root].exportSettings).toBe(
      tpl.exportSettings,
    );
  });

  it("round-trips future unknown optional fields and projects/preserves legacy 261 bundles", () => {
    const uuid = mkUuid();
    const tpl = mkTplTagX("div");
    const base = new FastBundler().bundle(tpl, uuid, "262-add-export-settings");
    const futureBundle = {
      ...base,
      version: "263-future-optional-field",
      map: {
        ...base.map,
        [base.root]: {
          ...base.map[base.root],
          exportSettings: JSON.stringify([{ id: "e1", format: "png" }]),
          futureOptionalMeta: { owner: "design-ops", version: 2 },
        },
      },
    };
    expect(() => checkBundleFields(futureBundle)).toThrow(
      "+ futureOptionalMeta",
    );
    expect(() =>
      checkBundleFields(futureBundle, undefined, { allowUnknownFields: true }),
    ).not.toThrow();

    const bundler = new FastBundler();
    const restored = ensureKnownTplTag(
      bundler.unbundleAndRecomputeParents(futureBundle, uuid),
    );
    restored.name = "Hero";
    const reBundled = bundler.bundle(restored, uuid, "262-add-export-settings");
    expect(reBundled.map[reBundled.root].futureOptionalMeta).toEqual({
      owner: "design-ops",
      version: 2,
    });
    expect(reBundled.map[reBundled.root].name).toBe("Hero");

    // Legacy 261 projection strips post-261 fields and downgrades version.
    const legacyProjected = JSON.parse(
      projectBundleForLegacy261(JSON.stringify(reBundled)),
    );
    expect(legacyProjected.version).toBe("261-add-arena-frame-source-frame");
    expect(legacyProjected.map[legacyProjected.root]).not.toHaveProperty(
      "exportSettings",
    );

    // Full save from a legacy 261 client preserves existing post-261 fields from DB.
    preserveFieldsAddedAfter261(reBundled, legacyProjected);
    expect(legacyProjected.map[legacyProjected.root].exportSettings).toBe(
      JSON.stringify([{ id: "e1", format: "png" }]),
    );

    expect(clientSupportsWireProtocol2("2")).toBe(true);
    expect(clientSupportsWireProtocol2("3")).toBe(true);
    expect(clientSupportsWireProtocol2("1")).toBe(false);
    expect(clientSupportsWireProtocol2(undefined)).toBe(false);
  });

  it("should work", function () {
    const component = mkComponent({
      name: "Component",
      tplTree: mkTplTagX("div"),
      params: [
        mkParam({
          name: "className",
          type: typeFactory.text(),
          paramType: "prop",
        }),
      ],
      type: ComponentType.Plain,
    });

    const instance = mkTplComponentX({
      component,
      args: { className: jsonLit("my-class") },
      baseVariant: TEST_GLOBAL_VARIANT,
    });
    const b = new Bundler();
    const componentUuid = mkUuid();
    const componentBundle = b.bundle(
      component,
      componentUuid,
      "1-some-version",
    );
    const instanceUuid = mkUuid();
    const instanceBundle = b.bundle(instance, instanceUuid, "1-some-version");
    expect(componentBundle).toEqual(jsonClone(componentBundle));
    expect(instanceBundle).toEqual(jsonClone(instanceBundle));

    const instance2 = b.unbundle(instanceBundle, instanceUuid);
    expect(instance2).toBe(instance);
    const component2 = b.unbundle(componentBundle, componentUuid);
    expect(component2).toBe(component);
    expect(b.bundle(component, componentUuid, "1-some-version")).toEqual(
      componentBundle,
    );
    expect(b.bundle(instance, instanceUuid, "1-some-version")).toEqual(
      instanceBundle,
    );
    expect(instance.component).toBe(component);

    const b2 = new Bundler();
    expect(() => b2.unbundle(instanceBundle, instanceUuid)).toThrow();
    expect(b2._addr2inst).toBeEmpty();
    expect(b2._uid2addr).toBeEmpty();

    const component3 = ensureKnownComponent(
      b2.unbundle(jsonClone(componentBundle), componentUuid),
    );
    expect(component3).not.toBe(component);
    const instance3 = ensureKnownTplComponent(
      b2.unbundle(jsonClone(instanceBundle), instanceUuid),
    );
    expect(instance3).not.toBe(instance);
    const cmp = new Comparator();
    expect(cmp.deepEq(component, component3)).toBe(true);
    expect(cmp.deepEq(instance, instance3)).toBe(true);
    expect(cmp.deepEq(component, instance)).toBe(false);
    expect(instance3.component).toBe(component3);

    component3.params.push(
      mkParam({
        name: "className2",
        type: typeFactory.text(),
        paramType: "prop",
      }),
    );
  });
});

it("releases strong ownership of removed nodes and restores their address on undo", () => {
  const uuid = mkUuid();
  const original = mkComponent({ name: "Component", tplTree: mkTplTagX("div"), type: ComponentType.Plain });
  const bundler = new FastBundler();
  const component = ensureKnownComponent(bundler.unbundleAndRecomputeParents(new Bundler().bundle(original, uuid, "1.0.0"), uuid));
  const parent = ensureKnownTplTag(component.tplTree);
  const child = mkTplTagX("div");
  child.parent = parent;
  const childrenChange = [{ inst: parent, field: "children" }];
  const initialSize = bundler._addr2inst.size;

  parent.children = [child];
  const attached = jsonClone(bundler.fastBundle(component, uuid, childrenChange));
  const address = bundler.addrOfUnsafe(child);
  expect(bundler._addr2inst.size).toBeGreaterThan(initialSize);
  parent.children = [];
  expect(bundler.fastBundle(component, uuid, childrenChange).map[address.iid]).toBeUndefined();
  expect(bundler._addr2inst.size).toBe(initialSize);
  expect(bundler.objByAddr(address)).toBe(child);

  // A partial server response can still mention an instance kept alive by undo.
  bundler.unbundlePartial({ ...attached, map: { [address.iid]: attached.map[address.iid] } }, uuid);
  expect(bundler.objByAddr(address)).toBe(child);

  parent.children = [child];
  expect(bundler.fastBundle(component, uuid, childrenChange).map[address.iid]).toBeDefined();
  expect(bundler.addrOf(child)).toEqual(address);
  expect(bundler.objByAddr(address)).toBe(child);
});

describe("bundler performance", () => {
  [10000 /*, 100000, 1000000*/].forEach((n) => {
    it(`should measure performance of unbundle and bundle operations [n=${n}]`, function () {
      const uuid = mkUuid();
      const bundle = mkLargeBundle(uuid, n);
      const instanceCount = Object.keys(bundle.map).length;
      expect(instanceCount).toBeGreaterThanOrEqual(n);

      const b = new Bundler();

      // Measure unbundle time
      const unbundleStartTime = performance.now();
      const unbundledRoot = b.unbundle(bundle, uuid);
      const unbundleTime = performance.now() - unbundleStartTime;

      expect(unbundledRoot).toBeDefined();
      expect(b._addr2inst.size).toEqual(instanceCount);

      // Measure bundle time
      const bundleStartTime = performance.now();
      const rebundled = b.bundle(unbundledRoot!, uuid, bundle.version);
      const bundleTime = performance.now() - bundleStartTime;

      expect(rebundled).toEqual(bundle);
      expect(Object.keys(rebundled.map)).toHaveLength(instanceCount);

      console.log(
        `[bundler performance n=${n}] ` +
          `Unbundle: ${unbundleTime.toFixed(3)}ms, ` +
          `Bundle: ${bundleTime.toFixed(3)}ms`,
      );
    });
  });
});

function mkLargeBundle(uuid: string, instances: number) {
  // Generate a single large component
  const largeComponent = mkComponent({
    name: "LargeComponent",
    tplTree: mkNestedTpls(instances),
    params: [
      mkParam({
        name: "prop1",
        type: typeFactory.text(),
        paramType: "prop",
      }),
      mkParam({
        name: "prop2",
        type: typeFactory.num(),
        paramType: "prop",
      }),
    ],
    type: ComponentType.Plain,
  });

  // Bundle the component
  const b = new Bundler();
  const bundle = b.bundle(largeComponent, uuid, "1.0.0");

  return bundle;
}

function mkNestedTpls(instances: number): TplTag {
  const tag = mkTplTagX("div");

  // Split remaining instances evenly among 3 children
  const instancesPerChild = Math.floor((instances - 1) / 3);
  const instancesRemaining = (instances - 1) % 3;
  if (instancesPerChild > 0) {
    tag.children.push(mkNestedTpls(instancesPerChild));
    tag.children.push(mkNestedTpls(instancesPerChild));
  }
  if (instancesPerChild + instancesRemaining > 0) {
    tag.children.push(mkNestedTpls(instancesPerChild + instancesRemaining));
  }

  return tag;
}
