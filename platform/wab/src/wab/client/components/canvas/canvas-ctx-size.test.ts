import { CanvasCtx, measureHugRootSize } from "@/wab/client/components/canvas/canvas-ctx";
import { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import { getFrameHeight, getFrameWidth, mkArenaFrame } from "@/wab/shared/Arenas";
import { ComponentType, mkComponent } from "@/wab/shared/core/components";
import { createSite } from "@/wab/shared/core/sites";
import { mkTplTag } from "@/wab/shared/core/tpls";
import { ensure } from "@/wab/shared/common";
import { notification } from "antd";
import $ from "jquery";
import { mock } from "vitest-mock-extended";

function fixture() {
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames.delete(id);
  });
  const disconnect = vi.fn();
  const observers: TestResizeObserver[] = [];
  class TestResizeObserver implements ResizeObserver {
    constructor(readonly callback: ResizeObserverCallback) { observers.push(this); }
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = disconnect;
  }
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  const site = createSite();
  const component = mkComponent({
    name: "Page",
    type: ComponentType.Plain,
    tplTree: mkTplTag("div"),
  });
  const frame = mkArenaFrame({ site, component, name: "Page", width: 800, height: 600 });
  frame.viewMode = "stretch";
  const studio = mock<StudioCtx>();
  const state = {
    full: false,
    edits: 0,
    canEdit: true,
    canEditProject: true,
    canEditBranch: true,
    isPublishedTemplate: false,
    isChanging: false,
    hasPendingModelChanges: false,
  };
  Object.defineProperties(studio, {
    fullPageHeight: { get: () => state.full },
    _changeCounter: { get: () => state.edits },
    isPublishedTemplate: { get: () => state.isPublishedTemplate },
  });
  studio.isChanging.mockImplementation(() => state.isChanging);
  studio.hasPendingModelChanges.mockImplementation(() => state.hasPendingModelChanges);
  studio.canEditProject.mockImplementation(() => state.canEditProject);
  studio.canEditBranch.mockImplementation(() => state.canEditBranch);
  studio.canEditComponent.mockImplementation(() => state.canEdit);
  studio.changeUnsafe.mockImplementation(async (fn) => {
    fn();
    state.edits += 1;
    return { isErr: () => false } as never;
  });
  studio.tplMgr.mockReturnValue({ describeArenaFrame: () => "Page" } as never);
  const canvas = new CanvasCtx({
    $viewport: $(document.createElement("iframe")),
    name: "Page",
  });
  canvas["observeUserBodySize"](studio, frame, document.body);
  const resizeFrom = (observer: TestResizeObserver, height: number) => observer.callback(
    [{ contentRect: { height } } as ResizeObserverEntry], observer,
  );
  const resize = (height: number) => resizeFrom(ensure(observers[0], "Initial observer"), height);
  const resizeLatest = (height: number) => resizeFrom(ensure(observers[observers.length - 1], "Latest observer"), height);
  const resizeTarget = (target: Element, width: number, height: number) => {
    const observer = ensure(observers[observers.length - 1], "Latest observer");
    observer.callback(
      [{ target, contentRect: { width, height }, borderBoxSize: [{ inlineSize: width, blockSize: height }] } as unknown as ResizeObserverEntry],
      observer,
    );
  };
  const paint = () => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(performance.now()));
  };
  return { canvas, frame, state, resize, paint, frames, disconnect, studio, resizeLatest, resizeTarget };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("applies full and viewport heights on the next frame without changing authored height", () => {
  const f = fixture();
  f.state.full = true;
  f.resize(2400);
  f.paint();
  expect(getFrameHeight(f.frame)).toBe(2400);
  f.state.full = false;
  f.resize(600);
  f.paint();
  expect(getFrameHeight(f.frame)).toBe(600);
  expect(f.frame.height).toBe(600);
  f.canvas.dispose();
});

it("uses the latest measurement once per frame even while content keeps resizing", () => {
  const f = fixture();
  for (let i = 0; i < 5; i++) {
    f.resize(1000 + i * 100);
  }
  expect(f.frames.size).toBe(1);
  f.paint();
  expect(getFrameHeight(f.frame)).toBe(1400);
  f.resize(1500);
  f.paint();
  expect(getFrameHeight(f.frame)).toBe(1500);
  f.canvas.dispose();
});

it("retains the feedback-loop limit and resets it for a height toggle", () => {
  const warning = vi.spyOn(notification, "warning").mockImplementation(() => undefined);
  const f = fixture();
  for (let i = 0; i < 20; i++) {
    f.resize(1000 + i * 100);
    f.paint();
  }
  expect(warning).toHaveBeenCalledTimes(1);
  expect(getFrameHeight(f.frame)).toBe(2400);
  f.state.full = true;
  f.resize(3000);
  f.paint();
  expect(getFrameHeight(f.frame)).toBe(3000);
  f.canvas.dispose();
});

it("cancels pending geometry updates when the canvas is disposed", () => {
  const f = fixture();
  f.resize(2400);
  f.canvas.dispose();
  expect(f.disconnect).toHaveBeenCalledTimes(1);
  expect(f.frames.size).toBe(0);
  f.paint();
  expect(getFrameHeight(f.frame)).toBe(600);
});


it("ignores already-queued observer delivery after disposal and preserves the cached measurement", () => {
  const f = fixture();
  f.resize(1900); f.paint();
  f.resize(2400);
  const queued = [...f.frames.values()];
  f.canvas.dispose(); f.canvas.dispose();
  queued.forEach((callback) => callback(performance.now()));
  f.resize(2800);
  expect(f.frames.size).toBe(0); expect(f.disconnect).toHaveBeenCalledOnce();
  expect(getFrameHeight(f.frame)).toBe(1900);
});

it("retires replaced observer callbacks without cancelling the new measurement task", () => {
  const f = fixture();
  f.resize(1600);
  const oldResize = f.resize;
  f.canvas["observeUserBodySize"](f.studio, f.frame, document.body);
  expect(f.disconnect).toHaveBeenCalledOnce();
  f.resizeLatest(2000);
  expect(f.frames.size).toBe(1);
  oldResize(3000);
  expect(f.frames.size).toBe(1);
  f.paint();
  expect(getFrameHeight(f.frame)).toBe(2000);
  f.canvas.dispose();
});

it("grows and shrinks hug width and height immediately and debounces persisting back to the frame without undo records", async () => {
  vi.useFakeTimers();
  const root = document.createElement("div");
  root.className = "__wab_root";
  document.body.appendChild(root);
  try {
    const f = fixture();
    f.canvas["observeUserBodySize"](f.studio, f.frame, document.body);
    f.frame.widthMode = "hug";
    f.frame.heightMode = "hug";
    f.resizeTarget(root, 1840, 920);
    f.paint();
    expect(getFrameWidth(f.frame)).toBe(1840);
    expect(getFrameHeight(f.frame)).toBe(920);
    // Not persisted yet before debounce settles.
    expect(f.frame.width).toBe(800);
    expect(f.frame.height).toBe(600);
    expect(f.studio.changeUnsafe).not.toHaveBeenCalled();

    // Subsequent resize within debounce window coalesces into a single write.
    f.resizeTarget(root, 2100, 1080);
    f.paint();
    await vi.advanceTimersByTimeAsync(250);
    expect(f.studio.changeUnsafe).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(200);
    expect(f.studio.changeUnsafe).toHaveBeenCalledTimes(1);
    expect(f.studio.changeUnsafe).toHaveBeenCalledWith(expect.any(Function), { skipUndoLog: true });
    expect(f.frame.width).toBe(2100);
    expect(f.frame.height).toBe(1080);

    // Hug mode can shrink below authored dimensions and persists the shrunk size.
    f.resizeTarget(root, 420, 320);
    f.paint();
    expect(getFrameWidth(f.frame)).toBe(420);
    expect(getFrameHeight(f.frame)).toBe(320);
    await vi.advanceTimersByTimeAsync(400);
    expect(f.studio.changeUnsafe).toHaveBeenCalledTimes(2);
    expect(f.frame.width).toBe(420);
    expect(f.frame.height).toBe(320);
    f.canvas.dispose();
  } finally {
    root.remove();
    vi.useRealTimers();
  }
});

it("does not persist hug dimensions when read-only or after canvas disposal, and cancels pending timers", async () => {
  vi.useFakeTimers();
  const root = document.createElement("div");
  root.className = "__wab_root";
  document.body.appendChild(root);
  try {
    const f = fixture();
    f.state.canEditProject = false;
    f.canvas["observeUserBodySize"](f.studio, f.frame, document.body);
    f.frame.widthMode = "hug";
    f.frame.heightMode = "hug";
    f.resizeTarget(root, 1200, 900);
    f.paint();
    await vi.advanceTimersByTimeAsync(500);
    expect(getFrameWidth(f.frame)).toBe(1200);
    expect(f.frame.width).toBe(800);
    expect(f.studio.changeUnsafe).not.toHaveBeenCalled();

    f.state.canEditProject = true;
    f.state.canEdit = false;
    f.resizeTarget(root, 1250, 920);
    f.paint();
    await vi.advanceTimersByTimeAsync(500);
    expect(f.frame.width).toBe(800);
    expect(f.studio.changeUnsafe).not.toHaveBeenCalled();

    f.state.canEdit = true;
    f.resizeTarget(root, 1300, 950);
    f.paint();
    f.canvas.dispose();
    await vi.advanceTimersByTimeAsync(500);
    expect(f.frame.width).toBe(800);
    expect(f.studio.changeUnsafe).not.toHaveBeenCalled();
  } finally {
    root.remove();
    vi.useRealTimers();
  }
});

it("keeps non-hug auto-derived page heights transient and does not overwrite authored height", async () => {
  vi.useFakeTimers();
  try {
    const f = fixture();
    f.state.full = true;
    f.resize(2400);
    f.paint();
    await vi.advanceTimersByTimeAsync(500);
    expect(getFrameHeight(f.frame)).toBe(2400);
    expect(f.frame.height).toBe(600);
    expect(f.studio.changeUnsafe).not.toHaveBeenCalled();
    f.canvas.dispose();
  } finally {
    vi.useRealTimers();
  }
});

it("does not let self-persisted hug updates reset the ResizeObserver loop guard", async () => {
  vi.useFakeTimers();
  const warning = vi.spyOn(notification, "warning").mockImplementation(() => undefined);
  const root = document.createElement("div");
  root.className = "__wab_root";
  document.body.appendChild(root);
  try {
    const f = fixture();
    f.canvas["observeUserBodySize"](f.studio, f.frame, document.body);
    f.frame.widthMode = "hug";
    f.frame.heightMode = "hug";
    for (let i = 0; i < 20; i++) {
      f.resizeTarget(root, 1000 + i * 50, 700 + i * 50);
      f.paint();
      await vi.advanceTimersByTimeAsync(450);
    }
    expect(warning).toHaveBeenCalledTimes(1);
    f.canvas.dispose();
  } finally {
    root.remove();
    vi.useRealTimers();
  }
});

it("keeps the loop guard intact even if ResizeObserver fires synchronously before changeUnsafe resolves", async () => {
  vi.useFakeTimers();
  const warning = vi.spyOn(notification, "warning").mockImplementation(() => undefined);
  const root = document.createElement("div");
  root.className = "__wab_root";
  document.body.appendChild(root);
  try {
    const f = fixture();
    let resolveChange: (() => void) | undefined;
    f.studio.changeUnsafe.mockImplementation(async (fn) => {
      fn();
      f.state.edits += 1;
      await new Promise<void>((resolve) => { resolveChange = resolve; });
      return { isErr: () => false } as never;
    });
    f.canvas["observeUserBodySize"](f.studio, f.frame, document.body);
    f.frame.widthMode = "hug";
    f.frame.heightMode = "hug";
    for (let i = 0; i < 20; i++) {
      f.resizeTarget(root, 1000 + i * 50, 700 + i * 50);
      f.paint();
      await vi.advanceTimersByTimeAsync(450);
      resolveChange?.();
    }
    expect(warning).toHaveBeenCalledTimes(1);
    f.canvas.dispose();
  } finally {
    root.remove();
    vi.useRealTimers();
  }
});

it("ignores width changes when widthMode is fixed", () => {
  const root = document.createElement("div");
  root.className = "__wab_root";
  document.body.appendChild(root);
  try {
    const f = fixture();
    f.canvas["observeUserBodySize"](f.studio, f.frame, document.body);
    f.frame.widthMode = "fixed";
    f.resizeTarget(root, 1600, 600);
    f.paint();
    expect(getFrameWidth(f.frame)).toBe(800);
    expect(f.frame.width).toBe(800);
    f.canvas.dispose();
  } finally {
    root.remove();
  }
});

it("includes outer position:absolute elements in Hug bounds, shrinks when moved/removed, and ignores deep clipped overflow", () => {
  const mockRect = (el: HTMLElement, rect: { left: number; top: number; width: number; height: number }) => {
    Object.defineProperty(el, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        ...rect,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
        x: rect.left,
        y: rect.top,
        toJSON: () => rect,
      }),
    });
  };
  const root = document.createElement("div");
  root.className = "__wab_root";
  // Mirror plasmic-antd6-config-provider rendering a sibling <style> before the page root.
  const providerStyle = document.createElement("style");
  const wrapper = document.createElement("div");
  wrapper.className = "__wab_component-wrapper";
  const pageRoot = document.createElement("div");
  pageRoot.className = "__wab_val_root __wab_tag";
  pageRoot.style.overflow = "hidden";
  const main = document.createElement("div");
  main.className = "__wab_tag";
  main.style.overflow = "hidden";
  const carousel = document.createElement("div");
  main.appendChild(carousel);
  const hiddenSection = document.createElement("section");
  hiddenSection.style.display = "none";
  const absButton = document.createElement("button");
  absButton.className = "__wab_tag";
  absButton.style.position = "absolute";
  pageRoot.append(main, hiddenSection, absButton);
  wrapper.appendChild(pageRoot);
  root.append(providerStyle, wrapper);
  document.body.appendChild(root);
  try {
    mockRect(root, { left: 0, top: 0, width: 430, height: 1460 });
    mockRect(wrapper, { left: 0, top: 0, width: 430, height: 1460 });
    mockRect(pageRoot, { left: 0, top: 0, width: 430, height: 1460 });
    // Clipped tall in-flow child (like VoteWorkspace height: 428.57%) must NOT blow up height!
    mockRect(main, { left: 0, top: 0, width: 430, height: 5794 });
    mockRect(carousel, { left: 0, top: 100, width: 1211, height: 154 });
    mockRect(hiddenSection, { left: 0, top: 0, width: 1280, height: 400 });
    mockRect(absButton, { left: 445, top: 64, width: 70, height: 34 });

    // Expands through __wab_component-wrapper to include absolute button (445 + 70 = 515),
    // ignores clipped in-flow height (5794), deep carousel (1211) & hidden section (1280),
    // and marks the authored root with data-wab-hug-height-root so 100vh unlocks.
    expect(measureHugRootSize(root, { hugWidth: true, hugHeight: true, fallbackWidth: 430, fallbackHeight: 1460 }))
      .toEqual({ width: 515, height: 1460 });
    expect(root.style.minWidth).toBe("515px");
    expect(root.style.minHeight).toBe("");
    expect(pageRoot.getAttribute("data-wab-hug-height-root")).toBe("true");

    // Also expands height when an outer absolute element extends below the root.
    mockRect(absButton, { left: 400, top: 1500, width: 70, height: 40 });
    expect(measureHugRootSize(root, { hugWidth: true, hugHeight: true, fallbackWidth: 515, fallbackHeight: 1460 }))
      .toEqual({ width: 470, height: 1540 });
    expect(root.style.minWidth).toBe("470px");
    expect(root.style.minHeight).toBe("1540px");

    // Clears transient min sizes and shrinks back once the absolute element is removed.
    absButton.remove();
    expect(measureHugRootSize(root, { hugWidth: true, hugHeight: true, fallbackWidth: 470, fallbackHeight: 1540 }))
      .toEqual({ width: 430, height: 1460 });
    expect(root.style.minWidth).toBe("");
    expect(root.style.minHeight).toBe("");

    // Removes data-wab-hug-height-root when heightMode leaves hug.
    measureHugRootSize(root, { hugWidth: true, hugHeight: false, fallbackWidth: 430, fallbackHeight: 1460 });
    expect(pageRoot.hasAttribute("data-wab-hug-height-root")).toBe(false);
  } finally {
    root.remove();
  }
});

it("measures outer position:absolute elements across iframe realms and avoids shrink-to-fit clamping", () => {
  const iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  try {
    const iframeDoc = ensure(iframe.contentDocument, "iframe document");
    const root = iframeDoc.createElement("div");
    root.className = "__wab_root";
    const pageRoot = iframeDoc.createElement("div");
    pageRoot.className = "__wab_val_root __wab_tag";
    const absButton = iframeDoc.createElement("button");
    absButton.className = "__wab_tag";
    absButton.style.position = "absolute";
    absButton.style.left = "445px";
    pageRoot.appendChild(absButton);
    root.appendChild(pageRoot);
    iframeDoc.body.appendChild(root);

    // Ensure this test genuinely exercises the cross-realm boundary.
    expect(absButton instanceof window.HTMLElement).toBe(false);

    Object.defineProperty(root, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, right: 219, bottom: 213, width: 219, height: 213, x: 0, y: 0, toJSON: () => ({}) }),
    });
    Object.defineProperty(absButton, "getBoundingClientRect", {
      configurable: true,
      value: () => {
        const leftPx = parseFloat(absButton.style.left || "445");
        // Simulate CSS shrink-to-fit wrapping to 34x88 at left:445 inside a 219px box,
        // vs full 70x34 natural width once unconstrained.
        const isUnconstrained = leftPx < 0;
        const width = isUnconstrained ? 70 : 34;
        const height = isUnconstrained ? 34 : 88;
        return {
          left: leftPx,
          top: 64,
          right: leftPx + width,
          bottom: 64 + height,
          width,
          height,
          x: leftPx,
          y: 64,
          toJSON: () => ({}),
        };
      },
    });

    expect(measureHugRootSize(root, { hugWidth: true, hugHeight: false, fallbackWidth: 219, fallbackHeight: 2000 }))
      .toEqual({ width: 515, height: 213 });
    expect(root.style.minWidth).toBe("515px");
    expect(absButton.style.left).toBe("445px");
  } finally {
    iframe.remove();
  }
});

it("expands collapsed containing blocks for bottom-pinned absolute scroll containers and restores on exit", () => {
  const iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  try {
    const iframeDoc = ensure(iframe.contentDocument, "iframe document");
    const root = iframeDoc.createElement("div");
    root.className = "__wab_root";
    const pageRoot = iframeDoc.createElement("div");
    pageRoot.className = "__wab_val_root __wab_tag";
    const screen = iframeDoc.createElement("div");
    screen.style.position = "relative";
    screen.style.minHeight = "12px";
    const appContent = iframeDoc.createElement("div");
    appContent.style.position = "absolute";
    appContent.style.top = "105px";
    appContent.style.bottom = "78px";
    appContent.style.overflowY = "auto";
    screen.appendChild(appContent);
    pageRoot.appendChild(screen);
    root.appendChild(pageRoot);
    iframeDoc.body.appendChild(root);

    const mockBox = (el: HTMLElement, fn: () => { left: number; top: number; width: number; height: number }) => {
      Object.defineProperty(el, "getBoundingClientRect", {
        configurable: true,
        value: () => {
          const r = fn();
          return { ...r, right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top, toJSON: () => r };
        },
      });
    };
    const screenHeight = () => {
      const explicit = parseFloat(screen.style.minHeight || "");
      return Number.isFinite(explicit) && explicit > 105 ? explicit : 105;
    };
    mockBox(root, () => ({ left: 0, top: 0, width: 430, height: screenHeight() + 108 }));
    mockBox(screen, () => ({ left: 0, top: 0, width: 430, height: screenHeight() }));
    mockBox(appContent, () => {
      const topPx = parseFloat(appContent.style.top || "105");
      // Simulate CSS: when cb is collapsed to 105px, top wins over bottom:78px,
      // but shifting top far negative reveals the pinned bottom (105 - 78 = 27px).
      const bottom = topPx < 0 ? 27 : Math.max(105, screenHeight() - 78);
      return { left: 0, top: topPx, width: 430, height: Math.max(0, bottom - topPx) };
    });
    Object.defineProperty(appContent, "clientHeight", { configurable: true, get: () => 0 });
    Object.defineProperty(appContent, "scrollHeight", { configurable: true, get: () => 1120 });

    // 105 (top) + 1120 (scrollHeight) + 78 (bottom inset) = 1303px screen, + 108px padding-bottom = 1411px root.
    expect(measureHugRootSize(root, { hugWidth: false, hugHeight: true, fallbackWidth: 430, fallbackHeight: 213 }))
      .toEqual({ width: 430, height: 1411 });
    expect(screen.style.minHeight).toBe("1303px");
    expect(screen.getAttribute("data-wab-hug-min-height")).toBe("true");
    expect(appContent.style.top).toBe("105px");

    // Restores original inline minHeight when leaving Hug height mode.
    measureHugRootSize(root, { hugWidth: false, hugHeight: false, fallbackWidth: 430, fallbackHeight: 1411 });
    expect(screen.style.minHeight).toBe("12px");
    expect(screen.hasAttribute("data-wab-hug-min-height")).toBe(false);
  } finally {
    iframe.remove();
  }
});
