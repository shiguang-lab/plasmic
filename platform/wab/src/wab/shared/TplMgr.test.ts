import { ComponentType } from "@/wab/shared/core/components";
import { mkParam } from "@/wab/shared/core/lang";
import { createSite } from "@/wab/shared/core/sites";
import { mkTplTagX, trackComponentRoot } from "@/wab/shared/core/tpls";
import { typeFactory } from "@/wab/shared/model/model-util";
import { createTplMgr } from "@/wab/shared/__testonly__/site-tests-utils";

describe("TplMgr.ensureSubtreeCorrectlyNamed", () => {
  it("deduplicates node names against siblings, params, and reserved names while allowing root on component root", () => {
    const site = createSite();
    const tplMgr = createTplMgr(site);
    const comp = tplMgr.addComponent({
      name: "Card",
      type: ComponentType.Plain,
    });
    comp.params.push(
      mkParam({
        name: "title",
        type: typeFactory.text(),
        paramType: "prop",
      }),
    );
    const childA = mkTplTagX("div", { name: "Title" });
    const childB = mkTplTagX("div", { name: "Item" });
    const childC = mkTplTagX("div", { name: "Item" });
    const root = mkTplTagX("div", { name: "root" }, [childA, childB, childC]);
    comp.tplTree = root;
    trackComponentRoot(comp);

    tplMgr.ensureSubtreeCorrectlyNamed(comp, root);

    expect(root.name).toBe("root");
    expect(childA.name).toBe("Title 2");
    expect(new Set([childB.name, childC.name])).toEqual(
      new Set(["Item", "Item 2"]),
    );

    const nonRoot = mkTplTagX("div", { name: "root" });
    root.children.push(nonRoot);
    nonRoot.parent = root;
    tplMgr.ensureSubtreeCorrectlyNamed(comp, nonRoot);
    expect(nonRoot.name).toBe("root 2");
  });

  it("handles thousands of similarly named descendants linearly", () => {
    const site = createSite();
    const tplMgr = createTplMgr(site);
    const comp = tplMgr.addComponent({ type: ComponentType.Frame });
    const children = Array.from({ length: 2500 }, () =>
      mkTplTagX("div", { name: "Vector" }),
    );
    const root = mkTplTagX("div", { name: "Frame" }, children);
    comp.tplTree = root;

    const start = performance.now();
    tplMgr.ensureSubtreeCorrectlyNamed(comp, root);
    const elapsedMs = performance.now() - start;

    const names = new Set(children.map((c) => c.name));
    expect(names.size).toBe(2500);
    expect(elapsedMs).toBeLessThan(2000);
  });
});
