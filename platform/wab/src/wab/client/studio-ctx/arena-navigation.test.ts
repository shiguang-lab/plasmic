import { COMMANDS } from "@/wab/client/commands/command";
import { fakeStudioCtx } from "@/wab/client/__testonly__/fake-init-ctx";
import { StyleMgr } from "@/wab/client/style-mgr";
import { DomActions, ViewportCtx } from "@/wab/client/studio-ctx/ViewportCtx";
import { ViewCtx } from "@/wab/client/studio-ctx/view-ctx";
import { ensure } from "@/wab/shared/common";
import { ComponentType } from "@/wab/shared/core/components";
import { getDedicatedArena } from "@/wab/shared/core/sites";
import { Box, Pt } from "@/wab/shared/geom";
import { SEARCH_PARAM_COMMENT } from "@/wab/shared/route/app-routes";
import { mkArenaFrame, mkMixedArena, updateAutoDerivedFrameWidth } from "@/wab/shared/Arenas";
import { TplMgr } from "@/wab/shared/TplMgr";
import { createSite } from "@/wab/shared/core/sites";
import { waitFor } from "@testing-library/react";
import { mock } from "vitest-mock-extended";

async function setup() {
  vi.spyOn(ViewCtx.prototype, "isVisible").mockReturnValue(false);
  const { studioCtx: sc, history } = fakeStudioCtx();
  vi.spyOn(sc, "tryZoomToFitArena").mockImplementation(() => undefined);
  await waitFor(() => expect(sc.initialRouteReady).toBe(true));
  const components = await sc.changeUnsafe(() =>
    ["First", "Second"].map((name) => sc.addComponent(name, {
      type: ComponentType.Plain, noSwitchArena: true,
    })),
  );
  const arenas = components.map((component) => ensure(
    getDedicatedArena(sc.site, component), "Dedicated arena",
  ));
  const viewport = new ViewportCtx({
    dom: mock<DomActions>(), initialArena: arenas[0],
    initialClipperBox: new Box(0, 0, 1000, 1000),
    initialClipperScroll: new Pt(0, 0),
  });
  sc.viewportCtx = viewport;
  sc.switchToComponentArena(components[0]);
  await sc.changeUnsafe(() => undefined);
  // Let initial arena/model notifications drain before observing repeated navigation.
  await new Promise((resolve) => setTimeout(resolve, 20));
  return { sc, history, components, arenas, async dispose() {
    await new Promise((resolve) => setTimeout(resolve, 10));
    viewport.dispose();
    sc.dispose();
  } };
}

afterEach(() => vi.restoreAllMocks());

it("publishes arena membership only after committed model edits, undo and redo", async () => {
  vi.spyOn(ViewCtx.prototype, "isVisible").mockReturnValue(false);
  const site = createSite();
  const component = new TplMgr({ site }).addComponent({ name: "Page", type: ComponentType.Plain });
  const arena = mkMixedArena("Native viewport");
  site.arenas.push(arena);
  const frame = mkArenaFrame({ site, component, name: "Page", width: 100, height: 100, left: 0, top: 0 });
  const { studioCtx: sc } = fakeStudioCtx({ site });
  await waitFor(() => expect(sc.initialRouteReady).toBe(true));
  const viewport = new ViewportCtx({ dom: mock<DomActions>(), initialArena: arena,
    initialClipperBox: new Box(0, 0, 1000, 800), initialClipperScroll: Pt.zero() });
  sc.viewportCtx = viewport;
  sc.switchToArena(arena);
  sc.createViewStateUndoRecord();
  const publish = vi.fn();
  const stop = viewport.store.subscribe(publish);
  try {
    expect(viewport.canvasPadding()).toEqual(Pt.zero());
    await sc.changeUnsafe(() => {
      arena.children.push(frame);
      expect(viewport.store.getState().hasFrames).toBe(false);
    });
    expect(viewport.store.getState().hasFrames).toBe(true);
    expect(viewport.canvasPadding()).toEqual(new Pt(950, 760));
    expect(publish).toHaveBeenCalledOnce();
    await sc.undo();
    expect(viewport.canvasPadding()).toEqual(Pt.zero());
    await sc.redo();
    expect(viewport.canvasPadding()).toEqual(new Pt(950, 760));
    expect(publish).toHaveBeenCalledTimes(3);
    await sc.changeUnsafe(() => { component.name = "Renamed"; });
    expect(publish).toHaveBeenCalledTimes(3);
  } finally { stop(); viewport.dispose(); sc.dispose(); }
});

it("keeps selection, viewport, animation preview and history stable when reopening the current component", async () => {
  const { sc, history, components, arenas, dispose } = await setup();
  try {
    const vc = ensure(sc.focusedViewCtx(), "Focused view context");
    sc.changeSelection(() => vc.setStudioFocusByTpl(components[0].tplTree));
    const location = history.location;
    const recent = sc.recentArenas;
    const stop = vi.spyOn(StyleMgr.prototype, "stopAllAnimationPreviews");
    const restore = vi.spyOn(sc, "restoreStudioViewportSnapshot");
    const frames = vi.fn();
    sc.framesChanged.add(frames);
    const push = vi.spyOn(history, "push");
    const replace = vi.spyOn(history, "replace");
    sc.switchToComponentArena(components[0]);
    sc.switchToArena(arenas[0], { replace: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sc.currentArena).toBe(arenas[0]);
    expect(vc.focusedTpl()).toBe(components[0].tplTree);
    expect(sc.recentArenas).toBe(recent);
    expect(history.location).toBe(location);
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
    expect(frames).not.toHaveBeenCalled();
  } finally {
    await dispose();
  }
});

it("switches to another component and supports history back", async () => {
  const { sc, history, components, arenas, dispose } = await setup();
  try {
    sc.switchToComponentArena(components[1]);
    expect(sc.currentArena).toBe(arenas[1]);
    history.back();
    await waitFor(() => expect(sc.currentArena).toBe(arenas[0]));
  } finally {
    await dispose();
  }
});

it("updates a renamed component's URL without resetting its current canvas", async () => {
  const { sc, history, components, arenas, dispose } = await setup();
  try {
    const previous = history.location;
    const stop = vi.spyOn(StyleMgr.prototype, "stopAllAnimationPreviews");
    await sc.changeUnsafe(() => sc.siteOps().tryRenameArenas([
      { arena: arenas[0], newName: "Renamed" },
    ]));
    expect(components[0].name).toBe("Renamed");
    expect(history.location.pathname).not.toBe(previous.pathname);
    expect(history.location.pathname).toContain("Renamed");
    expect(sc.currentArena).toBe(arenas[0]);
    expect(stop).not.toHaveBeenCalled();
  } finally {
    await dispose();
  }
});

it("keeps comment navigation and explicit stop-watching behavior on the same arena", async () => {
  const { sc, history, arenas, dispose } = await setup();
  try {
    const openThread = vi.spyOn(sc.commentsCtx, "waitForInitialCommentsLoad").mockResolvedValue();
    sc.switchToArena(arenas[0], { threadId: "thread" });
    expect(new URLSearchParams(history.location.search).get(SEARCH_PARAM_COMMENT)).toBe("thread");
    await waitFor(() => expect(openThread).toHaveBeenCalled());
    // Preserve the current watched player unless stopping was requested.
    sc.setWatchPlayerId(7);
    sc.isInteractiveMode = true;
    sc.switchToArena(arenas[0], { threadId: "thread", stopWatching: false });
    expect(sc.watchPlayerId).toBe(7);
    expect(sc.isInteractiveMode).toBe(false);
    sc.switchToArena(arenas[0], { threadId: "thread" });
    expect(sc.watchPlayerId).toBeNull();
  } finally {
    await dispose();
  }
});

it("fits a mixed arena synchronously on first switch from an empty arena using live hug width", async () => {
  vi.spyOn(ViewCtx.prototype, "isVisible").mockReturnValue(false);
  const site = createSite();
  const component = new TplMgr({ site }).addComponent({ name: "WidePage", type: ComponentType.Plain });
  const cover = mkMixedArena("Cover");
  const wide = mkMixedArena("Wide");
  const frame = mkArenaFrame({ site, component, name: "WidePage", width: 800, height: 6480, left: 0, top: 0 });
  frame.widthMode = "hug";
  wide.children.push(frame);
  site.arenas.push(cover, wide);
  updateAutoDerivedFrameWidth(frame, 11565);

  const { studioCtx: sc } = fakeStudioCtx({ site, initialUrl: "/projects/test?arena_type=custom&arena=Cover" });
  const dom = mock<DomActions>();
  const viewport = new ViewportCtx({
    dom, initialArena: cover,
    initialClipperBox: new Box(0, 0, 1440, 900),
    initialClipperScroll: Pt.zero(),
  });
  sc.viewportCtx = viewport;
  const closedRightPane = document.createElement("div");
  closedRightPane.className = "canvas-editor__right-pane";
  closedRightPane.getBoundingClientRect = () => ({ left: 1448, right: 1688, top: 58, bottom: 848, width: 240, height: 790, x: 1448, y: 58, toJSON: () => ({}) });
  document.body.appendChild(closedRightPane);
  try {
    await waitFor(() => expect(sc.initialRouteReady).toBe(true));
    expect(viewport.scale()).toBe(1);
    dom.scaleTo.mockClear();

    sc.switchToArena(wide);

    const expectedScale = Math.min((1440 - 40 - 40) / 11565, (900 - 40 - 80) / 6480, 1);
    expect(sc.currentArena).toBe(wide);
    expect(sc.focusedFrame()).toBeUndefined();
    expect(sc.focusedViewCtx()).toBeUndefined();
    expect(viewport.scale()).toBeCloseTo(expectedScale, 5);
    expect(dom.scaleTo).toHaveBeenCalledWith(expect.closeTo(expectedScale, 5), false);
  } finally {
    closedRightPane.remove();
    viewport.dispose();
    sc.dispose();
  }
});

it("does not select a frame when switching back to a mixed arena with a saved viewport", async () => {
  vi.spyOn(ViewCtx.prototype, "isVisible").mockReturnValue(false);
  const site = createSite();
  const component = new TplMgr({ site }).addComponent({ name: "BoardPage", type: ComponentType.Plain });
  const frameA = mkArenaFrame({ site, component, name: "BoardPageA", width: 800, height: 600, left: 0, top: 0 });
  const frameB = mkArenaFrame({ site, component, name: "BoardPageB", width: 800, height: 600, left: 0, top: 0 });
  const groupA = mkMixedArena("GroupA", [frameA]);
  const groupB = mkMixedArena("GroupB", [frameB]);
  site.arenas.push(groupA, groupB);
  const { studioCtx: sc } = fakeStudioCtx({ site, initialUrl: "/projects/test?arena_type=custom&arena=GroupA" });
  const viewport = new ViewportCtx({
    dom: mock<DomActions>(), initialArena: groupA,
    initialClipperBox: new Box(0, 0, 1440, 900),
    initialClipperScroll: Pt.zero(),
  });
  sc.viewportCtx = viewport;
  try {
    await waitFor(() => expect(sc.initialRouteReady).toBe(true));
    expect(sc.focusedFrame()).toBeUndefined();
    sc.setStudioFocusOnFrame({ frame: frameA, autoZoom: false });
    expect(sc.focusedFrame()).toBe(frameA);

    sc.switchToArena(groupB);
    expect(sc.currentArena).toBe(groupB);
    expect(sc.focusedFrame()).toBeUndefined();
    expect(sc.focusedViewCtx()).toBeUndefined();

    sc.switchToArena(groupA);
    expect(sc.currentArena).toBe(groupA);
    expect(sc.focusedFrame()).toBeUndefined();
    expect(sc.focusedViewCtx()).toBeUndefined();
  } finally {
    viewport.dispose();
    sc.dispose();
  }
});

it("ignores a closing right pane rect and preserves saved overview viewport on revisit", async () => {
  vi.spyOn(ViewCtx.prototype, "isVisible").mockReturnValue(false);
  const site = createSite();
  const tplMgr = new TplMgr({ site });
  const page = tplMgr.addComponent({ name: "Home", type: ComponentType.Page });
  const group = mkMixedArena("Group");
  const groupFrame = mkArenaFrame({ site, component: page, name: "Home", width: 800, height: 600, left: 0, top: 0 });
  group.children.push(groupFrame);
  site.arenas.push(group);

  const { studioCtx: sc } = fakeStudioCtx({ site, initialUrl: "/projects/test?arena_type=custom&arena=Group" });
  const dom = mock<DomActions>();
  const viewport = new ViewportCtx({
    dom, initialArena: group,
    initialClipperBox: new Box(0, 0, 1440, 900),
    initialClipperScroll: Pt.zero(),
  });
  sc.viewportCtx = viewport;
  const openRightPane = document.createElement("div");
  openRightPane.className = "canvas-editor__right-pane";
  openRightPane.setAttribute("data-open", "true");
  openRightPane.getBoundingClientRect = () => ({ left: 1192, right: 1432, top: 58, bottom: 848, width: 240, height: 790, x: 1192, y: 58, toJSON: () => ({}) });
  document.body.appendChild(openRightPane);
  try {
    await waitFor(() => expect(sc.initialRouteReady).toBe(true));
    sc.setStudioFocusOnFrame({ frame: groupFrame, autoZoom: false });
    expect(sc.canvasZoomPadding().right).toBe(268);

    await sc.openPageOverview();
    expect(sc.focusedFrame()).toBeUndefined();
    expect(sc.canvasZoomPadding().right).toBe(40);

    const zoomSpy = vi.spyOn(sc, "tryZoomToFitArena");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(zoomSpy).not.toHaveBeenCalled();

    sc.switchToArena(group);
    await sc.openPageOverview();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(zoomSpy).not.toHaveBeenCalled();

    const changeSpy = vi.spyOn(sc, "change");
    const changeUnsafeSpy = vi.spyOn(sc, "changeUnsafe");
    await COMMANDS.navigation.switchArena.execute(sc, { arena: group }, {});
    await new Promise((resolve) => setTimeout(resolve, 20));
    await sc.openPageOverview();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(changeSpy.mock.calls.filter(([, opts]) => !opts?.noUndoRecord)).toEqual([]);
    expect(changeUnsafeSpy).not.toHaveBeenCalled();
  } finally {
    openRightPane.remove();
    viewport.dispose();
    sc.dispose();
  }
});
