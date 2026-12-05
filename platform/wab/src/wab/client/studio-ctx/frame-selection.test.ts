import { buildValTree } from "@/wab/__testonly__/tpls";
import { $$$ } from "@/wab/shared/TplQuery";
import { ValState } from "@/wab/shared/eval/val-state";
import { waitFor } from "@testing-library/react";
import { DragMoveFrameManager } from "@/wab/client/FreestyleManipulator";
import { fakeStudioCtx } from "@/wab/client/__testonly__/fake-init-ctx";
import {
  getMarqueeFrames,
  selectAllInCanvas,
} from "@/wab/client/components/canvas/marquee-selection";
import { getFrameSelectionBounds } from "@/wab/client/components/canvas/selection-bounds";
import * as canvasUtil from "@/wab/client/components/canvas/studio-canvas-util";
import { PreviewCtx } from "@/wab/client/components/live/PreviewCtx";
import { ViewEditorController } from "@/wab/client/components/studio/view-editor";
import { ViewCtx } from "@/wab/client/studio-ctx/view-ctx";
import { DomActions, ViewportCtx } from "@/wab/client/studio-ctx/ViewportCtx";
import { ensure, ensureInstance } from "@/wab/shared/common";
import { ComponentType } from "@/wab/shared/core/components";
import { mkTplTag, mkTplTagX } from "@/wab/shared/core/tpls";
import { ValTag } from "@/wab/shared/core/val-nodes";
import { Box, Pt } from "@/wab/shared/geom";
import { ensureKnownTplTag } from "@/wab/shared/model/classes";
import $ from "jquery";
import { mock } from "vitest-mock-extended";

async function setup() {
  const { studioCtx } = fakeStudioCtx();
  await waitFor(() => expect(studioCtx.initialRouteReady).toBe(true));
  vi.spyOn(studioCtx, "tryZoomToFitArena").mockImplementation(() => undefined);
  const arena = await studioCtx.changeUnsafe(() => {
    const result = studioCtx.addArena("Pages");
    for (let index = 0; index < 2; index++) {
      const page = studioCtx.addComponent(`Page${index + 1}`, {
        type: ComponentType.Page,
        noSwitchArena: true,
      });
      studioCtx.tplMgr().addNewMixedArenaFrame(result, page.name, page, {
        width: 100,
        height: 100,
        insertPt: new Pt(index * 120, 0),
      });
      result.children[index].left = index * 120;
      result.children[index].top = 0;
    }
    return result;
  });
  const viewport = new ViewportCtx({
    dom: mock<DomActions>(),
    initialArena: arena,
    initialClipperBox: new Box(0, 0, 1000, 1000),
    initialClipperScroll: new Pt(0, 0),
  });
  studioCtx.viewportCtx = viewport;
  return {
    studioCtx,
    arena,
    frames: arena.children,
    async dispose() {
      await new Promise((resolve) => setTimeout(resolve, 10));
      viewport.dispose();
      studioCtx.dispose();
    },
  };
}

it("keeps distinct artboards selected, toggles with Shift, and clears for content focus", async () => {
  const { studioCtx, frames, dispose } = await setup();
  try {
    studioCtx.setStudioFocusOnFrames([frames[0], frames[1], frames[0]]);
    expect(studioCtx.focusedFrames()).toEqual(frames);
    expect(studioCtx.focusedFrame()).toBe(frames[0]);
    studioCtx.setStudioFocusOnFrame({
      frame: frames[0],
      appendToMultiSelection: true,
    });
    expect(studioCtx.focusedFrames()).toEqual([frames[1]]);
    studioCtx.setStudioFocusOnFrame({
      frame: frames[0],
      appendToMultiSelection: true,
    });
    expect(studioCtx.focusedFrames()).toEqual([frames[1], frames[0]]);
    studioCtx.setStudioFocusOnFrameContents(frames[0]);
    expect(studioCtx.focusedFrames()).toEqual([]);
    studioCtx.setStudioFocusOnFrame({ frame: undefined });
    expect(studioCtx.focusedViewCtx()).toBeUndefined();
  } finally {
    await dispose();
  }
});

it("selects all artboards from blank canvas or an artboard selection and combines their bounds", async () => {
  const { studioCtx, frames, dispose } = await setup();
  try {
    selectAllInCanvas(studioCtx);
    expect(studioCtx.focusedFrames()).toEqual(frames);
    expect(getFrameSelectionBounds(studioCtx)?.rect()).toEqual(
      new Box(0, 0, 220, 100).rect(),
    );
    studioCtx.setStudioFocusOnFrame({ frame: frames[1] });
    selectAllInCanvas(studioCtx);
    expect(studioCtx.focusedFrames()).toEqual(frames);
    studioCtx.setStudioFocusOnFrame({ frame: undefined });
    expect(getFrameSelectionBounds(studioCtx)).toBeUndefined();
  } finally {
    await dispose();
  }
});

it("keeps the inspector stable when all selected artboards are selected again", async () => {
  const { studioCtx, frames, dispose } = await setup();
  (() => selectAllInCanvas(studioCtx))();
  const vc = ensure(studioCtx.focusedViewCtx(), "Focused view context");
  const update = vi.fn();
  const readSelection = () => update(studioCtx.focusedFrames(), studioCtx.focusedViewCtx(), vc.focusedTpls());
  const stops = [studioCtx.selectionStore.subscribe(readSelection), vc.selectionStore.subscribe(readSelection)];
  const disposeObserver = () => stops.forEach((stop) => stop());
  try {
    update.mockClear();
    (() => selectAllInCanvas(studioCtx))();
    (() => studioCtx.setStudioFocusOnFrames([...frames, frames[0]]))();
    expect(studioCtx.focusedFrames()).toEqual(frames);
    expect(update).not.toHaveBeenCalled();
    (() => studioCtx.setStudioFocusOnFrames([frames[1]]))();
    expect(studioCtx.focusedFrames()).toEqual([frames[1]]);
    expect(update).toHaveBeenCalledTimes(1);
    (() => studioCtx.setStudioFocusOnFrameContents(frames[1]))();
    expect(studioCtx.focusedFrames()).toEqual([]);
    expect(update).toHaveBeenCalledTimes(2);
  } finally {
    disposeObserver();
    await dispose();
  }
});

it.each([0.5, 1, 2])(
  "marquee selects multiple complete artboards at zoom %s, excluding partial or hidden frames",
  async (zoom) => {
    const { studioCtx, frames, dispose } = await setup();
    try {
      const vcs = frames.map((frame, index) => {
        const vc = ensure(
          studioCtx.tryGetViewCtxForFrame(frame),
          "Expected view context",
        );
        vi.spyOn(vc, "isVisible").mockReturnValue(true);
        const viewport = document.createElement("iframe");
        vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(
          new DOMRect(100 + index * 120 * zoom, 200, 100 * zoom, 100 * zoom),
        );
        vc.canvasCtx.viewport = vi.fn(() => viewport);
        return vc;
      });
      const start = new Pt(100, 200);
      const end = new Pt(100 + 220 * zoom, 200 + 100 * zoom);
      expect(getMarqueeFrames(studioCtx, Box.spanning(start, end))).toEqual(
        frames,
      );
      expect(getMarqueeFrames(studioCtx, Box.spanning(end, start))).toEqual(
        frames,
      );
      expect(
        getMarqueeFrames(
          studioCtx,
          Box.spanning(start, new Pt(end.x - 1, end.y)),
        ),
      ).toEqual([frames[0]]);
      vi.spyOn(vcs[1], "isVisible").mockReturnValue(false);
      expect(getMarqueeFrames(studioCtx, Box.spanning(start, end))).toEqual([
        frames[0],
      ]);
    } finally {
      await dispose();
    }
  },
);

it("limits selection to the current arena, including after switching arenas", async () => {
  const { studioCtx, frames, dispose } = await setup();
  try {
    studioCtx.setStudioFocusOnFrames(frames);
    await studioCtx.changeUnsafe(() => studioCtx.addArena("Other"));
    expect(studioCtx.focusedFrames()).toEqual([]);
    studioCtx.setStudioFocusOnFrames(frames);
    expect(studioCtx.focusedFrames()).toEqual([]);
    expect(getMarqueeFrames(studioCtx, new Box(0, 0, 1000, 1000))).toEqual([]);
  } finally {
    await dispose();
  }
});

it("moves selected artboards together and restores their positions and selection with one undo", async () => {
  const { studioCtx, frames, dispose } = await setup();
  try {
    for (const frame of frames) {
      const vc = ensure(
        studioCtx.tryGetViewCtxForFrame(frame),
        "Expected view context",
      );
      const element = document.createElement("div");
      document.createElement("div").appendChild(element);
      Object.defineProperties(element, {
        offsetLeft: { get: () => frame.left },
        offsetTop: { get: () => frame.top },
        offsetWidth: { value: 100 },
        offsetHeight: { value: 100 },
      });
      vc.canvasCtx.viewportContainer = vi.fn(() => element);
    }
    await studioCtx.changeUnsafe(() =>
      studioCtx.setStudioFocusOnFrames(frames),
    );
    const manager = new DragMoveFrameManager(
      studioCtx,
      frames[0],
      new Pt(0, 0),
    );
    expect(manager.aborted()).toBe(false);
    await manager.drag(new Pt(20, 30), {
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
    });
    manager.endDrag();
    await studioCtx.changeUnsafe(() => undefined);
    expect(frames.map((frame) => [frame.left, frame.top])).toEqual([
      [20, 30],
      [140, 30],
    ]);
    await studioCtx.undo();
    expect(frames.map((frame) => [frame.left, frame.top])).toEqual([
      [0, 0],
      [120, 0],
    ]);
    expect(studioCtx.focusedFrames()).toEqual(frames);
  } finally {
    await dispose();
  }
});

async function setupArtboardGestures() {
  const fixture = await setup();
  const { studioCtx, frames } = fixture;
  const canvas = document.body.appendChild(document.createElement("div"));
  const views = frames.map((frame) => {
    const view = ensure(studioCtx.tryGetViewCtxForFrame(frame), "Each frame in the selection fixture must have a view context");
    const container = canvas.appendChild(document.createElement("div"));
    Object.defineProperties(container, {
      offsetLeft: { get: () => frame.left },
      offsetTop: { get: () => frame.top },
      offsetWidth: { value: frame.width },
      offsetHeight: { value: frame.height },
    });
    view.canvasCtx.viewportContainer = vi.fn(() => container);
    view.canvasCtx.$body = vi.fn(() => $(container));
    view.canvasCtx.$wabInternalElements = vi.fn(() => []);
    return { view, container };
  });
  const editor = new ViewEditorController({
    studioCtx,
    viewCtx: undefined,
    previewCtx: mock<PreviewCtx>(),
    renderInteractive: false,
    renderDocs: false,
    renderDevMode: true,
    panelsHidden: false,
  });
  const emit = async (
    type: "Down" | "Move" | "Up",
    target: HTMLElement,
    view: ViewCtx | undefined,
    x: number,
    y: number,
    shiftKey = false,
  ) => {
    const event = new MouseEvent(`pointer${type.toLowerCase()}`, {
      bubbles: true,
      cancelable: true,
      screenX: x,
      screenY: y,
      clientX: x,
      clientY: y,
      shiftKey,
    });
    target.dispatchEvent(event);
    await Reflect.get(editor, `handleMouse${type}`).call(editor, event, view);
  };
  return {
    ...fixture,
    views,
    emit,
    positions: () => frames.map((frame) => [frame.left, frame.top]),
    async dispose() {
      canvas.remove();
      await fixture.dispose();
    },
  };
}

it.each(["canvas-editor__free-frames", "canvas-editor__frames"])(
  "clears the selected node and inspector target when clicking the empty %s surface",
  async (surfaceClass) => {
    const f = await setupArtboardGestures();
    const { view, container } = f.views[0];
    const surface = ensure(container.parentElement, "Expected the canvas surface");
    surface.className = surfaceClass;
    try {
      view.changeSelection(() => view.setStudioFocusByTpl(view.component.tplTree));
      expect(f.studioCtx.focusedViewCtx()).toBe(view);
      await f.emit("Down", surface, view, 110, 50);
      await f.emit("Up", surface, view, 110, 50);
      expect(view.focusedTpls()).toEqual([]);
      expect(f.studioCtx.focusedOrFirstViewCtx()).toBeUndefined();
      expect(f.studioCtx.focusedFrames()).toEqual([]);
    } finally {
      await f.dispose();
    }
  },
);

it("selects by title on click, moves a single artboard from its title or body, and adds another by Shift-clicking its title", async () => {
  const f = await setupArtboardGestures();
  const { view, container } = f.views[0];
  const title = container.appendChild(document.createElement("span"));
  title.dataset.canvasArtboardUid = String(f.frames[0].uid);
  const otherTitle = f.views[1].container.appendChild(document.createElement("span"));
  otherTitle.dataset.canvasArtboardUid = String(f.frames[1].uid);
  try {
    await f.emit("Down", title, undefined, 5, 5);
    await f.emit("Up", title, undefined, 5, 5);
    expect(f.positions()).toEqual([[0, 0], [120, 0]]);
    expect(f.studioCtx.focusedFrames()).toEqual([f.frames[0]]);
    await f.emit("Down", title, undefined, 5, 5);
    await f.emit("Move", title, undefined, 15, 15);
    await f.emit("Up", title, undefined, 25, 35);
    await f.studioCtx.changeUnsafe(() => undefined);
    expect(f.positions()).toEqual([[20, 30], [120, 0]]);
    await f.emit("Down", container, view, 30, 25);
    await f.emit("Move", container, view, 40, 35);
    await f.emit("Up", container, view, 50, 55);
    await f.studioCtx.changeUnsafe(() => undefined);
    expect(f.positions()).toEqual([[40, 60], [120, 0]]);
    expect(f.studioCtx.focusedFrames()).toEqual([f.frames[0]]);
    await f.emit("Down", otherTitle, undefined, 120, 0, true);
    await f.emit("Up", otherTitle, undefined, 120, 0, true);
    expect(f.studioCtx.focusedFrames()).toEqual(f.frames);
    await f.emit("Down", title, undefined, 10, 10);
    await f.emit("Move", title, undefined, 20, 20);
    await f.emit("Up", title, undefined, 30, 40);
    await f.studioCtx.changeUnsafe(() => undefined);
    expect(f.positions()).toEqual([[60, 90], [140, 30]]);
    expect(f.studioCtx.focusedFrames()).toEqual(f.frames);
  } finally {
    await f.dispose();
  }
});

it.each(["root", "full-viewport child"])("selects the %s on click and moves the artboard on the first drag", async (target) => {
  const f = await setupArtboardGestures();
  const { view, container } = f.views[0];
  const root = container.appendChild(document.createElement("div"));
  const pageRoot = ensureKnownTplTag(view.component.tplTree);
  const tpl = target === "root" ? pageRoot : mkTplTag("div");
  if (tpl !== pageRoot) {
    await f.studioCtx.changeUnsafe(() => {
      pageRoot.children.push(tpl);
      tpl.parent = pageRoot;
    });
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(100);
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(100);
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
  }
  const val = new ValTag({
    tpl,
    children: [],
    className: "",
    key: tpl.uuid,
    fullKey: tpl.uuid,
    frameUid: f.frames[0].uid,
    fibers: [],
    parent: undefined,
    valOwner: undefined,
    slotInfo: undefined,
  });
  const hitTest = vi.spyOn(canvasUtil, "closestTaggedNonTextDomElt").mockReturnValue($(root));
  vi.spyOn(view.getViewOps(), "getFinalFocusable").mockReturnValue({
    val,
    focusedDom: $(root),
    focusedTpl: tpl,
    focusedCloneKey: undefined,
  });
  vi.spyOn(view.getViewOps(), "tryFocusDomElt").mockImplementation(() => {
    view.changeSelection(() => view.setStudioFocusByTpl(tpl));
    return val;
  });
  try {
    await f.emit("Down", root, view, 10, 10);
    await f.emit("Up", root, view, 10, 10);
    expect(view.focusedTpls()).toEqual([tpl]);
    expect(f.studioCtx.focusedFrames()).toEqual([]);
    expect(f.positions()).toEqual([[0, 0], [120, 0]]);

    f.studioCtx.changeSelection(() =>
      f.studioCtx.setStudioFocusOnFrame({ frame: undefined, autoZoom: false }),
    );
    await f.emit("Down", root, view, 15, 15);
    expect(f.studioCtx.focusedViewCtx()).toBeUndefined();
    await f.emit("Move", root, view, 35, 45);
    expect(f.positions()).toEqual([[20, 30], [120, 0]]);
    await f.emit("Up", root, view, 35, 45);
    await f.studioCtx.changeUnsafe(() => undefined);
    expect(f.studioCtx.focusedFrames()).toEqual([f.frames[0]]);
    await f.studioCtx.undo();
    expect(f.positions()).toEqual([[0, 0], [120, 0]]);
  } finally {
    hitTest.mockRestore();
    vi.restoreAllMocks();
    await f.dispose();
  }
});

it("moves an unselected artboard from the empty space outside its root", async () => {
  const f = await setupArtboardGestures();
  const { view, container } = f.views[0];
  view.canvasCtx.$wabInternalElements = () => [$(container)];
  try {
    f.studioCtx.changeSelection(() =>
      f.studioCtx.setStudioFocusOnFrame({ frame: f.frames[1], autoZoom: false }),
    );
    await f.emit("Down", container, view, 15, 15);
    expect(f.studioCtx.focusedFrames()).toEqual([f.frames[1]]);
    await f.emit("Move", container, view, 35, 45);
    expect(f.positions()).toEqual([[20, 30], [120, 0]]);
    await f.emit("Up", container, view, 35, 45);
    await f.studioCtx.changeUnsafe(() => undefined);
    expect(f.studioCtx.focusedFrames()).toEqual([f.frames[0]]);
  } finally {
    await f.dispose();
  }
});

it("moves the full selection from a member's body and still selects and drills into a clicked layer", async () => {
  const f = await setupArtboardGestures();
  const { view, container } = f.views[1];
  const layer = container.appendChild(document.createElement("button"));
  const hitTest = vi.spyOn(canvasUtil, "closestTaggedNonTextDomElt").mockReturnValue($(layer));
  const ops = view.getViewOps();
  const focusLayer = vi.spyOn(ops, "tryFocusDomElt").mockImplementation(() => {
    f.studioCtx.setStudioFocusOnFrameContents(f.frames[1]);
    return undefined;
  });
  const drillDown = vi.spyOn(ops, "deepFocusElement").mockImplementation(() => undefined);
  vi.spyOn(ops, "getFinalFocusable").mockReturnValue({
    val: null,
    focusedDom: null,
    focusedTpl: null,
  });
  try {
    f.studioCtx.changeSelection(() => f.studioCtx.setStudioFocusOnFrames(f.frames));
    await f.emit("Down", layer, view, 130, 10);
    await f.emit("Move", layer, view, 140, 20);
    await f.emit("Up", layer, view, 150, 40);
    await f.studioCtx.changeUnsafe(() => undefined);
    expect(f.positions()).toEqual([[20, 30], [140, 30]]);
    expect(f.studioCtx.focusedFrames()).toEqual(f.frames);
    expect(focusLayer).not.toHaveBeenCalled();
    await f.studioCtx.undo();
    expect(f.positions()).toEqual([[0, 0], [120, 0]]);
    expect(f.studioCtx.focusedFrames()).toEqual(f.frames);

    await f.emit("Down", layer, view, 130, 10);
    await f.emit("Move", layer, view, 131, 11);
    expect(f.studioCtx.focusedFrames()).toEqual(f.frames);
    await f.emit("Up", layer, view, 131, 11);
    expect(focusLayer).toHaveBeenCalledOnce();
    expect(f.studioCtx.focusedFrames()).toEqual([]);
    await f.emit("Down", layer, view, 130, 10);
    await f.emit("Up", layer, view, 130, 10);
    expect(drillDown).toHaveBeenCalledWith($(layer));
    expect(f.positions()).toEqual([[0, 0], [120, 0]]);
  } finally {
    hitTest.mockRestore();
    await f.dispose();
  }
});

it("moves the artboard when its root node is selected and still selects a clicked child", async () => {
  const f = await setupArtboardGestures();
  const { view, container } = f.views[0];
  const pageRoot = ensureKnownTplTag(view.component.tplTree);
  const child = mkTplTag("div");
  await f.studioCtx.changeUnsafe(() => {
    pageRoot.children.push(child);
    child.parent = pageRoot;
  });
  const childDom = container.appendChild(document.createElement("div"));
  const childVal = new ValTag({
    tpl: child,
    children: [],
    className: "",
    key: child.uuid,
    fullKey: child.uuid,
    frameUid: f.frames[0].uid,
    fibers: [],
    parent: undefined,
    valOwner: undefined,
    slotInfo: undefined,
  });
  const hitTest = vi.spyOn(canvasUtil, "closestTaggedNonTextDomElt").mockReturnValue($(childDom));
  const ops = view.getViewOps();
  vi.spyOn(ops, "getFinalFocusable").mockReturnValue({
    val: childVal,
    focusedDom: $(childDom),
    focusedTpl: child,
    focusedCloneKey: undefined,
  });
  vi.spyOn(ops, "tryFocusDomElt").mockImplementation(() => {
    view.changeSelection(() => view.setStudioFocusByTpl(child));
    return childVal;
  });
  try {
    await f.studioCtx.changeUnsafe(() =>
      view.setStudioFocusByTpl(pageRoot),
    );
    expect(f.studioCtx.focusedFrames()).toEqual([]);
    await f.emit("Down", childDom, view, 15, 15);
    await f.emit("Move", childDom, view, 35, 45);
    await f.emit("Up", childDom, view, 35, 45);
    await f.studioCtx.changeUnsafe(() => undefined);
    expect(f.positions()).toEqual([[20, 30], [120, 0]]);
    expect(view.focusedTpls()).toEqual([pageRoot]);

    await f.emit("Down", childDom, view, 35, 45);
    await f.emit("Up", childDom, view, 35, 45);
    expect(view.focusedTpls()).toEqual([child]);
    expect(f.positions()).toEqual([[20, 30], [120, 0]]);
  } finally {
    hitTest.mockRestore();
    await f.dispose();
  }
});

it.each([false, true])("selects successive layout children on double-click (published=%s)", async (published) => {
  const f = await setupArtboardGestures();
  const { studioCtx } = f;
  const { view, container } = f.views[0];
  try {
    const frame = f.frames[0];
    const component = frame.container.component;
    const baseVariant = component.variants[0];
    const leaf = mkTplTagX("span", { baseVariant });
    const row = mkTplTagX("div", { baseVariant }, [leaf]);
    const section = mkTplTagX("section", { baseVariant }, [row]);
    await studioCtx.changeUnsafe(() => $$$(component.tplTree).append(section));
    const runtime = buildValTree(frame.container);
    const root = ensureInstance(runtime.contents?.[0], ValTag);
    const sectionVal = ensureInstance(root.children.find((child) => child.tpl === section), ValTag);
    const rowVal = ensureInstance(sectionVal.children[0], ValTag);
    const leafVal = ensureInstance(rowVal.children[0], ValTag);

    const rootDom = container.appendChild(document.createElement("div"));
    const sectionDom = rootDom.appendChild(document.createElement("section"));
    const rowDom = sectionDom.appendChild(document.createElement("div"));
    const leafDom = rowDom.appendChild(document.createElement("span"));
    const elements = new Map([[root.tpl, rootDom], [sectionVal.tpl, sectionDom], [rowVal.tpl, rowDom], [leafVal.tpl, leafDom]]);
    vi.spyOn(studioCtx, "isPublishedTemplate", "get").mockReturnValue(published);
    vi.spyOn(view, "valState").mockReturnValue(new ValState({ sysRoot: runtime, globalRoot: runtime }));
    vi.spyOn(view, "dom2focusObj").mockReturnValue(leafVal);
    vi.spyOn(view.renderState, "tpl2bestVal").mockImplementation((tpl) => [root, sectionVal, rowVal, leafVal].find((val) => val.tpl === tpl));
    vi.spyOn(view, "selectionDom").mockImplementation((target) => $(ensure(elements.get(ensureKnownTplTag(target.tpl)), "Selected layer DOM")));
    vi.spyOn(canvasUtil, "closestTaggedNonTextDomElt").mockReturnValue($(leafDom));
    view.canvasCtx.doc = () => document;

    for (const expected of [root, sectionVal, sectionVal, rowVal, rowVal, leafVal]) {
      await f.emit("Down", leafDom, view, 20, 20);
      await f.emit("Up", leafDom, view, 20, 20);
      await studioCtx.changeUnsafe(() => undefined);
      expect(ensureKnownTplTag(view.focusedTpl()).tag).toBe(expected.tpl.tag);
      expect(view.focusedDomElt()?.[0]).toBe(elements.get(expected.tpl));
    }
  } finally {
    await f.dispose();
    vi.restoreAllMocks();
  }
});
