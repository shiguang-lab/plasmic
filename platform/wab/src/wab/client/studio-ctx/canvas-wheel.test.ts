import { mkArenaFrame } from "@/wab/shared/Arenas";
import { TplMgr } from "@/wab/shared/TplMgr";
import { ComponentType } from "@/wab/shared/core/components";
import { createSite } from "@/wab/shared/core/sites";
import { fakeRegistryViewCtx, fakeStudioCtx } from "@/wab/client/__testonly__/fake-init-ctx";
import { createViewportFixture } from "@/wab/client/__testonly__/viewport";
import { ensure } from "@/wab/shared/common";
import { Arena } from "@/wab/shared/model/classes";

function setup() {
  const site = createSite();
  const component = new TplMgr({ site }).addComponent({ name: "Wheel", type: ComponentType.Plain });
  const frame = mkArenaFrame({ site, component, width: 100, height: 100, name: "Wheel" });
  const { studioCtx } = fakeStudioCtx({ site });
  const clipper = document.createElement("div");
  const overlay = document.createElement("div");
  const iframe = document.createElement("iframe");
  clipper.append(iframe, overlay);
  document.body.append(clipper);
  vi.spyOn(studioCtx, "canvasClipper").mockReturnValue(clipper);
  vi.spyOn(studioCtx, "zoom", "get").mockReturnValue(0.5);
  vi.spyOn(iframe, "getBoundingClientRect").mockReturnValue(
    new DOMRect(200, 100, 400, 300),
  );
  const panel = document.createElement("div");
  panel.style.overflowX = "auto";
  panel.style.overflowY = "auto";
  iframe.contentDocument?.body.append(panel);
  for (const [key, value] of Object.entries({
    clientWidth: 800,
    clientHeight: 600,
    scrollWidth: 1200,
    scrollHeight: 1800,
  })) {
    Object.defineProperty(panel, key, { value });
  }
  panel.scrollTo = vi.fn((options?: ScrollToOptions | number, y?: number) => {
    const opts =
      typeof options === "number" ? { left: options, top: y } : (options ?? {});
    panel.scrollTop = opts.top ?? panel.scrollTop;
    panel.scrollLeft = opts.left ?? panel.scrollLeft;
  });
  const { view: vc } = fakeRegistryViewCtx(studioCtx, frame);
  vc.canvasCtx.viewport.mockReturnValue(iframe);
  vc.canvasCtx.getActualTargetUnderCanvasOverlay.mockReturnValue(panel);
  return { studioCtx, vc, panel, overlay, clipper };
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("content wheel routing through Studio overlays", () => {
  it("scrolls both axes under the outer overlay at canvas zoom without clearing Alt measurement state", () => {
    const { studioCtx, vc, panel, overlay, clipper } = setup();
    studioCtx.markKeydown(18);
    clipper.addEventListener("wheel", studioCtx.handleCanvasWheel, {
      passive: false,
    });
    const event = new WheelEvent("wheel", {
      altKey: true,
      clientX: 300,
      clientY: 175,
      deltaX: 80,
      deltaY: 220,
      bubbles: true,
      cancelable: true,
    });
    overlay.dispatchEvent(event);
    expect(vc.canvasCtx.getActualTargetUnderCanvasOverlay).toHaveBeenCalledWith(
      200,
      150,
    );
    expect(panel.scrollTop).toBe(220);
    expect(panel.scrollLeft).toBe(80);
    expect(event.defaultPrevented).toBe(true);
    expect(studioCtx.isAltDown()).toBe(true);
    studioCtx.markKeyup(18);
    expect(studioCtx.isAltDown()).toBe(false);
  });

  it("also routes iframe events using the supplied Studio coordinates", () => {
    const { studioCtx, vc, panel } = setup();
    const event = new WheelEvent("wheel", {
      altKey: true,
      clientX: 200,
      clientY: 150,
      deltaY: 75,
      cancelable: true,
    });
    studioCtx.handleWheel(event, 300, 175);
    expect(vc.canvasCtx.getActualTargetUnderCanvasOverlay).toHaveBeenCalledWith(
      200,
      150,
    );
    expect(panel.scrollTop).toBe(75);
  });

  it.each([
    { altKey: false },
    { altKey: true, ctrlKey: true },
    { altKey: true, metaKey: true },
  ])("does not intercept normal pan or zoom gestures: %j", (keys) => {
    const { studioCtx, vc, panel } = setup();
    studioCtx.handleWheel(
      new WheelEvent("wheel", { ...keys, deltaY: 50 }),
      300,
      175,
    );
    expect(
      vc.canvasCtx.getActualTargetUnderCanvasOverlay,
    ).not.toHaveBeenCalled();
    expect(panel.scrollTo).not.toHaveBeenCalled();
  });

  it("leaves interactive scrolling and points outside artboards to existing handlers", () => {
    const { studioCtx, vc, panel } = setup();
    const event = new WheelEvent("wheel", { altKey: true, deltaY: 50 });
    studioCtx.handleWheel(event, 50, 50);
    studioCtx.isInteractiveMode = true;
    studioCtx.handleWheel(event, 300, 175);
    expect(
      vc.canvasCtx.getActualTargetUnderCanvasOverlay,
    ).not.toHaveBeenCalled();
    expect(panel.scrollTo).not.toHaveBeenCalled();
  });

  it("coalesces wheel scroll deltas into a single scrollBy per animation frame and flushes before panning", () => {
    const { studioCtx, vc } = setup();
    const viewport = ensure(createViewportFixture().viewportCtx, "Viewport");
    studioCtx.viewportCtx = viewport;
    const arena = new Arena({ name: "Wheel", children: [vc.arenaFrame()], metadata: null });
    studioCtx.site.arenas.push(arena);
    vi.spyOn(studioCtx, "currentArena", "get").mockReturnValue(arena);
    const scrollBy = vi.spyOn(viewport, "scrollBy").mockImplementation(() => undefined);
    vi.spyOn(studioCtx, "showPanningCursor").mockImplementation(() => undefined);
    vi.spyOn(studioCtx, "hidePanningCursor").mockImplementation(() => undefined);
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const e1 = new WheelEvent("wheel", { deltaX: 12, deltaY: 24, cancelable: true });
    const e2 = new WheelEvent("wheel", { deltaX: 8, deltaY: 16, cancelable: true });
    studioCtx.handleWheel(e1, 300, 175);
    studioCtx.handleWheel(e2, 300, 175);

    expect(e1.defaultPrevented).toBe(true);
    expect(e2.defaultPrevented).toBe(true);
    expect(scrollBy).not.toHaveBeenCalled();
    expect(rafCallbacks).toHaveLength(1);

    rafCallbacks.shift()!(16);
    expect(scrollBy).toHaveBeenCalledTimes(1);
    expect(scrollBy).toHaveBeenCalledWith(expect.objectContaining({ x: 20, y: 40 }));

    scrollBy.mockClear();
    studioCtx.handleWheel(new WheelEvent("wheel", { deltaX: 5, deltaY: -10, cancelable: true }), 300, 175);
    expect(scrollBy).not.toHaveBeenCalled();
    studioCtx.startPanning(new MouseEvent("pointerdown", { screenX: 100, screenY: 100 }));
    expect(scrollBy).toHaveBeenCalledTimes(1);
    expect(scrollBy).toHaveBeenCalledWith(expect.objectContaining({ x: 5, y: -10 }));
    studioCtx.endPanning();

    // Restoring a viewport snapshot cancels stale pending wheel deltas so they
    // cannot shift the newly restored arena/position one frame later.
    scrollBy.mockClear();
    const cancelRaf = vi.mocked(window.cancelAnimationFrame);
    cancelRaf.mockClear();
    const enqueueTransform = vi.spyOn(viewport, "enqueueTransform").mockImplementation(() => undefined);
    studioCtx.handleWheel(new WheelEvent("wheel", { deltaX: 30, deltaY: 60, cancelable: true }), 300, 175);
    expect(scrollBy).not.toHaveBeenCalled();
    studioCtx.restoreStudioViewportSnapshot(
      { scale: 1, scroll: viewport.scroll(), canvasPadding: viewport.canvasPadding() },
      false,
    );
    expect(cancelRaf).toHaveBeenCalledTimes(1);
    expect(enqueueTransform).toHaveBeenCalledTimes(1);
    for (const cb of rafCallbacks.splice(0)) {
      cb(32);
    }
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("in interactive mode, keeps scrollable iframe regions native and pans canvas elsewhere", () => {
    const { studioCtx, vc, panel } = setup();
    const viewport = ensure(createViewportFixture().viewportCtx, "Viewport");
    studioCtx.viewportCtx = viewport;
    const arena = new Arena({ name: "Wheel", children: [vc.arenaFrame()], metadata: null });
    studioCtx.site.arenas.push(arena);
    vi.spyOn(studioCtx, "currentArena", "get").mockReturnValue(arena);
    const scrollBy = vi.spyOn(viewport, "scrollBy").mockImplementation(() => undefined);
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    studioCtx.isInteractiveMode = true;

    const iframeDoc = vc.canvasCtx.viewport().contentDocument!;
    const button = iframeDoc.createElement("button");
    iframeDoc.body.append(button);
    iframeDoc.documentElement.style.overflow = "hidden";
    const iframeView = iframeDoc.defaultView as typeof window;
    const nonScrollableEvent = new iframeView.WheelEvent("wheel", {
      view: iframeView,
      deltaX: 30,
      deltaY: 40,
      bubbles: true,
      cancelable: true,
    });
    button.dispatchEvent(nonScrollableEvent);
    studioCtx.handleWheel(nonScrollableEvent, 300, 175);
    expect(nonScrollableEvent.defaultPrevented).toBe(true);
    for (const cb of rafCallbacks.splice(0)) {
      cb(16);
    }
    expect(scrollBy).toHaveBeenCalledWith(expect.objectContaining({ x: 30, y: 40 }));

    // A scrollable container inside the iframe must remain native.
    scrollBy.mockClear();
    const inner = iframeDoc.createElement("div");
    panel.append(inner);
    const scrollableEvent = new iframeView.WheelEvent("wheel", {
      view: iframeView,
      deltaY: 60,
      bubbles: true,
      cancelable: true,
    });
    inner.dispatchEvent(scrollableEvent);
    studioCtx.handleWheel(scrollableEvent, 300, 175);
    expect(scrollableEvent.defaultPrevented).toBe(false);
    expect(rafCallbacks).toHaveLength(0);
    expect(scrollBy).not.toHaveBeenCalled();

    // Explicit overscroll containment also stays native.
    const contained = iframeDoc.createElement("div");
    contained.style.overscrollBehaviorY = "contain";
    iframeDoc.body.append(contained);
    // jsdom does not expose overscroll-behavior on computed styles.
    const getComputedStyle = iframeView.getComputedStyle.bind(iframeView);
    const containedStyle = getComputedStyle(contained);
    Object.defineProperty(containedStyle, "overscrollBehaviorY", { value: "contain" });
    vi.spyOn(iframeView, "getComputedStyle").mockImplementation((el) =>
      el === contained ? containedStyle : getComputedStyle(el),
    );
    const containedEvent = new iframeView.WheelEvent("wheel", {
      view: iframeView,
      deltaY: 40,
      bubbles: true,
      cancelable: true,
    });
    contained.dispatchEvent(containedEvent);
    studioCtx.handleWheel(containedEvent, 300, 175);
    expect(containedEvent.defaultPrevented).toBe(false);
    expect(rafCallbacks).toHaveLength(0);
  });
});
