import { fakeStudioCtx } from "@/wab/client/__testonly__/fake-init-ctx";
import { deleteComponent } from "@/wab/client/operations/delete-component";
import { mkArenaFrame, mkMixedArena } from "@/wab/shared/Arenas";
import { $$$ } from "@/wab/shared/TplQuery";
import { getBaseVariant } from "@/wab/shared/Variants";
import { assert } from "@/wab/shared/common";
import { ComponentType } from "@/wab/shared/core/components";
import { mkTplComponent } from "@/wab/shared/core/tpls";
import { Component, TplTag } from "@/wab/shared/model/classes";

describe("deleteComponent", () => {
  function setup() {
    const { studioCtx } = fakeStudioCtx();
    // Deleting a component the studio is focused on triggers an arena switch;
    // stub it out so the operation under test doesn't drive navigation.
    vi.spyOn(studioCtx, "switchToArena").mockImplementation(() => {});
    const tplMgr = studioCtx.tplMgr();
    // deleteComponent mutates the model directly, so it must run in a change.
    const runDeleteOperation = (component: Component) =>
      studioCtx.changeUnsafe(() =>
        deleteComponent(component, studioCtx.site, studioCtx, tplMgr),
      );
    return { studioCtx, runDeleteOperation };
  }

  it("deletes a component with no usages", async () => {
    const { studioCtx, runDeleteOperation } = setup();
    const component = studioCtx.addComponent("Comp", {
      type: ComponentType.Plain,
    });
    expect(studioCtx.site.components).toContain(component);

    const result = await runDeleteOperation(component);

    assert(result.isOk(), "expected success");
    expect(studioCtx.site.components).not.toContain(component);
  });

  it("deletes a page component", async () => {
    const { studioCtx, runDeleteOperation } = setup();
    const page = studioCtx.addComponent("Home", { type: ComponentType.Page });

    const result = await runDeleteOperation(page);

    assert(result.isOk(), "expected success");
    expect(studioCtx.site.components).not.toContain(page);
  });

  it("removes a mixed arena emptied by deleting its last page", async () => {
    const { studioCtx, runDeleteOperation } = setup();
    const page = studioCtx.addComponent("Cover", { type: ComponentType.Page });
    const frame = mkArenaFrame({
      site: studioCtx.site,
      name: "Cover",
      component: page,
      width: 390,
      height: 844,
    });
    const arena = mkMixedArena("Cover", [frame]);
    studioCtx.site.arenas.push(arena);

    const result = await runDeleteOperation(page);

    assert(result.isOk(), "expected success");
    expect(studioCtx.site.components).not.toContain(page);
    expect(studioCtx.site.arenas).not.toContain(arena);
    expect(studioCtx.site.pageArenas.some((item) => item.component === page)).toBe(
      false,
    );
  });

  it("keeps a mixed arena that still has another page after deletion", async () => {
    const { studioCtx, runDeleteOperation } = setup();
    const cover = studioCtx.addComponent("Cover", { type: ComponentType.Page });
    const home = studioCtx.addComponent("Home", { type: ComponentType.Page });
    const coverFrame = mkArenaFrame({
      site: studioCtx.site,
      name: "Cover",
      component: cover,
      width: 390,
      height: 844,
    });
    const homeFrame = mkArenaFrame({
      site: studioCtx.site,
      name: "Home",
      component: home,
      width: 390,
      height: 844,
    });
    const arena = mkMixedArena("Board", [coverFrame, homeFrame]);
    studioCtx.site.arenas.push(arena);

    const result = await runDeleteOperation(cover);

    assert(result.isOk(), "expected success");
    expect(studioCtx.site.arenas).toContain(arena);
    expect(arena.children).toEqual([homeFrame]);
  });

  it("switches away from a mixed arena emptied by deleting the current page", async () => {
    const { studioCtx, runDeleteOperation } = setup();
    const cover = studioCtx.addComponent("Cover", { type: ComponentType.Page });
    const home = studioCtx.addComponent("Home", { type: ComponentType.Page });
    const coverFrame = mkArenaFrame({
      site: studioCtx.site,
      name: "Cover",
      component: cover,
      width: 390,
      height: 844,
    });
    const homeFrame = mkArenaFrame({
      site: studioCtx.site,
      name: "Home",
      component: home,
      width: 390,
      height: 844,
    });
    const coverArena = mkMixedArena("Cover", [coverFrame]);
    const homeArena = mkMixedArena("Home", [homeFrame]);
    studioCtx.site.arenas.push(coverArena, homeArena);
    studioCtx.currentArena = coverArena;

    const result = await runDeleteOperation(cover);

    assert(result.isOk(), "expected success");
    expect(studioCtx.site.arenas).not.toContain(coverArena);
    expect(studioCtx.site.arenas).toContain(homeArena);
    expect(studioCtx.switchToArena).toHaveBeenCalledWith(homeArena, {
      replace: true,
    });
  });

  it("errors instead of deleting when the component is still referenced", async () => {
    const { studioCtx, runDeleteOperation } = setup();
    const target = studioCtx.addComponent("Target", {
      type: ComponentType.Plain,
    });
    const user = studioCtx.addComponent("User", {
      type: ComponentType.Plain,
    });

    // Make `user` reference `target` by instantiating it in user's tree.
    const userRoot = user.tplTree as TplTag;
    $$$(userRoot).append(mkTplComponent(target, getBaseVariant(user)));

    const result = await runDeleteOperation(target);

    expect(result.isErr()).toBe(true);
    expect(studioCtx.site.components).toContain(target);
  });

  it("refuses to delete the default page wrapper", async () => {
    const { studioCtx, runDeleteOperation } = setup();
    const wrapper = studioCtx.addComponent("Wrapper", {
      type: ComponentType.Plain,
    });
    studioCtx.site.pageWrapper = wrapper;

    const result = await runDeleteOperation(wrapper);

    expect(result.isErr()).toBe(true);
    expect(studioCtx.site.components).toContain(wrapper);
  });

  it("refuses to delete a sub-component", async () => {
    const { studioCtx, runDeleteOperation } = setup();
    const parent = studioCtx.addComponent("Parent", {
      type: ComponentType.Plain,
    });
    const sub = studioCtx.addComponent("Sub", {
      type: ComponentType.Plain,
    });
    sub.superComp = parent;
    parent.subComps.push(sub);

    const result = await runDeleteOperation(sub);

    expect(result.isErr()).toBe(true);
    expect(studioCtx.site.components).toContain(sub);
  });
});
