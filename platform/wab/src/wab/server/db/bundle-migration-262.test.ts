import { migrate } from "@/wab/server/bundle-migrations/262-add-export-settings";

describe("bundle migration 262-add-export-settings", () => {
  it("adds exportSettings: null to ArenaFrame and TplNode subclasses while preserving existing values", async () => {
    const bundle: any = {
      root: "1",
      deps: [],
      version: "261-add-arena-frame-source-frame",
      map: {
        f1: { __type: "ArenaFrame" },
        f2: { __type: "ArenaFrame", exportSettings: '[{"id":"a"}]' },
        t1: { __type: "TplTag" },
        t2: { __type: "TplComponent" },
        t3: { __type: "TplSlot" },
        other: { __type: "Component" },
      },
    };
    await migrate(bundle, {} as any, {} as any);
    expect(bundle.map.f1.exportSettings).toBeNull();
    expect(bundle.map.f2.exportSettings).toBe('[{"id":"a"}]');
    expect(bundle.map.t1.exportSettings).toBeNull();
    expect(bundle.map.t2.exportSettings).toBeNull();
    expect(bundle.map.t3.exportSettings).toBeNull();
    expect("exportSettings" in bundle.map.other).toBe(false);
  });
});
