import { DomActions, ViewportCtx } from "@/wab/client/studio-ctx/ViewportCtx";
import { TplMgr } from "@/wab/shared/TplMgr";
import { ComponentType } from "@/wab/shared/core/components";
import { createSite, getDedicatedArena } from "@/wab/shared/core/sites";
import { Box, Pt } from "@/wab/shared/geom";
import { MockProxy, mock } from "vitest-mock-extended";

vi.useFakeTimers();

const site = createSite();
const tplMgr = new TplMgr({ site });
const page = tplMgr.addComponent({
  name: "My Page",
  type: ComponentType.Page,
});
const pageArena = getDedicatedArena(site, page)!;
const emptyArena = tplMgr.addArena("Empty Arena");

describe("ViewportCtx", () => {
  let domScroll: Pt;
  let dom: MockProxy<DomActions>;
  let ctx: ViewportCtx;
  beforeEach(() => {
    domScroll = new Pt(0, 0);
    dom = mock<DomActions>();
    dom.applyLayerTransform = undefined;
    dom.scrollBy.mockImplementation((delta) => {
      domScroll = domScroll.plus(delta);
      setTimeout(() => ctx.setScroll(domScroll));
    });
    dom.scrollTo.mockImplementation((pt) => {
      domScroll = pt;
      setTimeout(() => ctx.setScroll(domScroll));
    });
  });
  afterEach(() => {
    vi.runAllTimers();
    expect(ctx.isTransforming()).toBe(false);
  });

  test("canvasPadding is 0 when there are no arena frames", () => {
    ctx = new ViewportCtx({
      dom,
      initialArena: null,
      initialClipperBox: Box.fromRect({
        left: 10,
        top: 10,
        width: 30,
        height: 40,
      }),
      initialClipperScroll: Pt.zero(),
    });
    expect(ctx.canvasPadding()).toEqual(new Pt(0, 0));
    expect(dom.updateCanvasPadding).toHaveBeenCalledWith(new Pt(0, 0));

    ctx.setArena(emptyArena);
    expect(ctx.canvasPadding()).toEqual(new Pt(0, 0));
    // Since the canvas padding didn't change,
    // setCanvasPadding should only have been called once.
    expect(dom.updateCanvasPadding).toHaveBeenCalledWith(new Pt(0, 0));
  });
  test("canvasPadding is 95% of clipper size and updates DOM", () => {
    ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: Box.fromRect({
        left: 0,
        top: 0,
        width: 1000,
        height: 500,
      }),
      initialClipperScroll: Pt.zero(),
    });
    expect(ctx.canvasPadding()).toEqual(new Pt(950, 475));
    expect(dom.updateCanvasPadding).toHaveBeenCalledWith(new Pt(950, 475));

    ctx.setClipperBox(
      Box.fromRect({ left: 10, top: 20, width: 200, height: 800 }),
    );
    expect(ctx.canvasPadding()).toEqual(new Pt(190, 760));
    expect(dom.updateCanvasPadding).toHaveBeenCalledWith(new Pt(190, 760));

    ctx.setClipperBox(
      Box.fromRect({ left: 10, top: 20, width: 1512, height: 844 }),
    );
    expect(ctx.canvasPadding()).toEqual(new Pt(1436, 802));
    expect(dom.updateCanvasPadding).toHaveBeenCalledWith(new Pt(1436, 802));
  });
  test.each([0.19, 1, 2])(
    "sidebar resizing keeps canvas points at the same screen position at scale %s",
    (scale) => {
      ctx = new ViewportCtx({
        dom,
        initialArena: pageArena,
        initialClipperBox: Box.fromRect({
          left: 56,
          top: 80,
          width: 1400,
          height: 900,
        }),
        initialClipperScroll: Pt.zero(),
      });
      ctx.setArenaScalerSize(new Pt(5000, 3000));
      ctx.scaleAtMidPt(scale);
      ctx.scrollTo(ctx.canvasPadding().sub(new Pt(80, 100)));
      vi.runAllTimers();

      const point = new Pt(150, 200);
      const clientPoint = ctx.scalerToClient(point);
      for (let i = 0; i < 10; i++) {
        for (const width of [1104, 1400]) {
          ctx.setClipperBox(
            Box.fromRect({ left: 56, top: 80, width, height: 900 }),
          );
          vi.runAllTimers();
          expect(ctx.scalerToClient(point).x).toBeCloseTo(clientPoint.x);
          expect(ctx.scalerToClient(point).y).toBeCloseTo(clientPoint.y);
          expect(ctx.clientToScaler(clientPoint).x).toBeCloseTo(point.x);
          expect(ctx.clientToScaler(clientPoint).y).toBeCloseTo(point.y);
          expect(ctx.scale()).toBe(scale);
        }
      }
    },
  );
  test("arenaSize scales and updates DOM", () => {
    ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: Box.fromRect({
        left: 10,
        top: 20,
        width: 30,
        height: 40,
      }),
      initialClipperScroll: Pt.zero(),
      scrollPaddingRatio: 1,
    });

    ctx.setArenaScalerSize(new Pt(25, 15));
    expect(ctx.arenaSize()).toEqual(new Pt(25, 15));
    expect(dom.updateArenaSize).toHaveBeenCalledWith(new Pt(25, 15));

    ctx.scaleAtMidPt(2);
    expect(ctx.arenaSize()).toEqual(new Pt(50, 30));
    expect(dom.updateArenaSize).toHaveBeenCalledWith(new Pt(50, 30));
  });
  test("scrollBy updates DOM and receives setScroll callback", () => {
    ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: Box.fromRect({
        left: 0,
        top: 0,
        width: 1000,
        height: 500,
      }),
      initialClipperScroll: Pt.zero(),
      scrollPaddingRatio: 1,
    });

    ctx.scrollBy(new Pt(10, 20));
    expect(dom.scrollBy).toHaveBeenCalledWith(new Pt(10, 20), false);
    expect(ctx.isTransforming()).toBe(true);
    expect(ctx.scroll()).toEqual(new Pt(0, 0));
    vi.runAllTimers();
    expect(ctx.scroll()).toEqual(new Pt(10, 20));

    ctx.scrollBy(new Pt(-5, -1), {
      smooth: true,
    });
    expect(dom.scrollBy).toHaveBeenCalledWith(new Pt(-5, -1), true);
    expect(ctx.isTransforming()).toBe(true);
    expect(ctx.scroll()).toEqual(new Pt(10, 20));
    vi.runAllTimers();
    expect(ctx.scroll()).toEqual(new Pt(5, 19));
  });
  test.each([new Pt(-3000, -2000), new Pt(6000, 4000)])(
    "panning beyond an edge keeps the requested world position: %s",
    (worldTarget) => {
      ctx = new ViewportCtx({
        dom,
        initialArena: pageArena,
        initialClipperBox: new Box(0, 0, 1000, 500),
        initialClipperScroll: Pt.zero(),
      });
      ctx.setArenaScalerSize(new Pt(1440, 1024));
      const initialPadding = ctx.canvasPadding();
      ctx.panTo(worldTarget.plus(initialPadding));
      vi.runAllTimers();
      expect(ctx.visibleScalerBox().topLeft()).toEqual(worldTarget);
      expect(ctx.scroll().x).toBeGreaterThanOrEqual(0);
      expect(ctx.scroll().y).toBeGreaterThanOrEqual(0);
      // A second move in the same gesture must include the shifted DOM origin.
      const nextTarget = worldTarget.plus(new Pt(-4000, -3000));
      ctx.panTo(nextTarget.plus(ctx.canvasPadding()));
      vi.runAllTimers();
      expect(ctx.visibleScalerBox().topLeft()).toEqual(nextTarget);
      expect(ctx.clientToScaler(ctx.scalerToClient(new Pt(100, 200)))).toEqual(
        new Pt(100, 200),
      );
    },
  );

  test("wheel panning extends the canvas without losing the requested movement", () => {
    ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: new Box(0, 0, 1000, 500),
      initialClipperScroll: Pt.zero(),
    });
    const before = ctx.visibleScalerBox().topLeft();
    ctx.scrollBy(new Pt(-2500, -1500));
    vi.runAllTimers();
    expect(ctx.visibleScalerBox().topLeft()).toEqual(
      before.plus(new Pt(-2500, -1500)),
    );
  });

  test("scrollTo updates DOM and receives setScroll callback", () => {
    ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: Box.fromRect({
        left: 0,
        top: 0,
        width: 1000,
        height: 500,
      }),
      initialClipperScroll: Pt.zero(),
      scrollPaddingRatio: 1,
    });

    ctx.scrollTo(new Pt(10, 20));
    expect(dom.scrollTo).toHaveBeenCalledWith(new Pt(10, 20), false);
    expect(ctx.isTransforming()).toBe(true);
    expect(ctx.scroll()).toEqual(new Pt(0, 0));
    vi.runAllTimers();
    expect(ctx.scroll()).toEqual(new Pt(10, 20));

    ctx.scrollTo(new Pt(30, 10), {
      smooth: true,
    });
    expect(dom.scrollTo).toHaveBeenCalledWith(new Pt(30, 10), true);
    expect(ctx.isTransforming()).toBe(true);
    expect(ctx.scroll()).toEqual(new Pt(10, 20));
    vi.runAllTimers();
    expect(ctx.scroll()).toEqual(new Pt(30, 10));
  });
  test("scaleAtFixedPt does math and updates DOM", () => {
    ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: Box.fromRect({
        left: 100,
        top: 10,
        width: 500,
        height: 400,
      }),
      initialClipperScroll: Pt.zero(),
      scrollPaddingRatio: 1,
    });
    ctx.setArenaScalerSize(new Pt(400, 300));

    ctx.scaleAtFixedPt(2, new Pt(100, 200), new Pt(300, 350));
    expect(ctx.scale()).toEqual(2);
    expect(dom.updateArenaSize).toHaveBeenCalledWith(new Pt(800, 600));
    expect(dom.scaleTo).toHaveBeenCalledWith(2, false);
    // scroll = (100,10) + (500,400) - (300,350) + (100,200)*2
    expect(dom.scrollTo).toHaveBeenCalledWith(new Pt(500, 460), false);

    ctx.scaleAtFixedPt(0.5, new Pt(100, 200), new Pt(300, 350), {
      smooth: true,
    });
    expect(ctx.scale()).toEqual(0.5);
    expect(dom.updateArenaSize).toHaveBeenCalledWith(new Pt(200, 150));
    expect(dom.scaleTo).toHaveBeenCalledWith(0.5, true);
    // scroll = (100,10) + (500,400) - (300,350) + (100,200)*0.5
    expect(dom.scrollTo).toHaveBeenCalledWith(new Pt(350, 160), true);
  });
  test("scaleAtMidPt does math and updates DOM", () => {
    ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: Box.fromRect({
        left: 100,
        top: 10,
        width: 500,
        height: 400,
      }),
      initialClipperScroll: new Pt(500, 400), // top-left of visibleScalerBox is (0,0)
      scrollPaddingRatio: 1,
    });
    ctx.setArenaScalerSize(new Pt(400, 300));

    ctx.scaleAtMidPt(2);
    // ctx.scaleAtFixedPt(2, new Pt(100,200), new Pt(300, 350));
    expect(ctx.scale()).toEqual(2);
    expect(dom.updateArenaSize).toHaveBeenCalledWith(new Pt(800, 600));
    expect(dom.scaleTo).toHaveBeenCalledWith(2, false);
    // scroll = (100,10) + (500,400) - (350,210) + (250,200)*2
    expect(dom.scrollTo).toHaveBeenCalledWith(new Pt(750, 600), false);
    vi.resetAllMocks();

    // sanity check scaleAtMidPt(2) == scaleAtFixedPt(2, (250,200), (350,210))
    // DOM should not be called again
    ctx.scaleAtFixedPt(2, new Pt(250, 200), new Pt(350, 210));
    expect(dom.updateArenaSize).not.toHaveBeenCalled();
    expect(dom.scaleTo).not.toHaveBeenCalled();
    expect(dom.scrollTo).not.toHaveBeenCalled();
  });
  test("zooming back to the artboards releases distant scroll space and keeps the pointer anchored", () => {
    ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: new Box(0, 0, 1000, 500),
      initialClipperScroll: Pt.zero(),
    });
    ctx.setArenaScalerSize(new Pt(3000, 2000));
    const padding = ctx.canvasPadding();
    ctx.panTo(new Pt(-2_000_000, -1_000_000));
    vi.runAllTimers();
    expect(ctx.canvasPadding().x).toBeGreaterThan(2_000_000);

    const pointer = new Pt(650, 200);
    const distantTarget = ctx.clientToScaler(pointer);
    ctx.scaleAtFixedPt(2, distantTarget, pointer);
    vi.runAllTimers();
    expect(ctx.scalerToClient(distantTarget)).toEqual(pointer);

    const target = new Pt(900, 750);
    ctx.scaleAtFixedPt(1.25, target, pointer);
    vi.runAllTimers();
    expect(ctx.scalerToClient(target)).toEqual(pointer);
    expect(ctx.canvasPadding()).toEqual(padding);
  });
  test("zoomToFitScalerBox does math and updates DOM", () => {
    ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: Box.fromRect({
        left: 100,
        top: 10,
        width: 500,
        height: 400,
      }),
      initialClipperScroll: new Pt(500, 400), // top-left of visibleScalerBox is (0,0)
      scrollPaddingRatio: 1,
    });
    ctx.setArenaScalerSize(new Pt(400, 300));

    ctx.zoomToScalerBox(
      Box.fromRect({ left: 0, top: 0, width: 400, height: 300 }),
      {
        minPadding: 50,
      },
    );
    expect(ctx.scale()).toEqual(1);
    expect(dom.updateArenaSize).toHaveBeenCalledWith(new Pt(400, 300));
    expect(dom.scaleTo).toHaveBeenCalledWith(1, false);
    expect(dom.scrollTo).toHaveBeenCalledWith(new Pt(450, 350), false);
  });
  test("scale and scroll affects visibleScalerBox", () => {
    ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: Box.fromRect({
        top: 0,
        left: 0,
        width: 1000,
        height: 500,
      }),
      initialClipperScroll: Pt.zero(),
      scrollPaddingRatio: 1,
    });

    for (const scale of [0.5, 1, 2]) {
      ctx.scaleAtMidPt(scale);
      // DOM scroll is measured from the expanded surface, while visible points
      // retain their world coordinates.
      ctx.setScroll(ctx.canvasPadding().sub(new Pt(1000, 500)));
      expect(ctx.visibleScalerBox()).toEqual(
        Box.fromRect({
          left: -1000 / scale,
          top: -500 / scale,
          width: 1000 / scale,
          height: 500 / scale,
        }),
      );
      ctx.setScroll(ctx.canvasPadding());
      expect(ctx.visibleScalerBox()).toEqual(
        Box.fromRect({
          left: 0,
          top: 0,
          width: 1000 / scale,
          height: 500 / scale,
        }),
      );
    }
  });
  test.each([-10000, 10000])(
    "fits an artboard at world coordinate %s without negative DOM scroll",
    (coordinate) => {
      ctx = new ViewportCtx({
        dom,
        initialArena: pageArena,
        initialClipperBox: Box.fromRect({
          left: 56,
          top: 80,
          width: 1000,
          height: 700,
        }),
        initialClipperScroll: Pt.zero(),
      });
      ctx.setArenaScalerSize(new Pt(400, 300));
      const artboard = Box.fromRect({
        left: coordinate,
        top: coordinate,
        width: 400,
        height: 300,
      });
      ctx.zoomToScalerBox(artboard, { minPadding: 50 });
      vi.runAllTimers();
      expect(domScroll.x).toBeGreaterThanOrEqual(0);
      expect(domScroll.y).toBeGreaterThanOrEqual(0);
      const center = ctx.scalerToClient(artboard.midpt());
      expect(center.x).toBeCloseTo(ctx.clipperBox().midpt().x);
      expect(center.y).toBeCloseTo(ctx.clipperBox().midpt().y);
      const before = ctx.clientToScaler(center);
      ctx.scaleAtFixedPt(ctx.scale() * 2, before, center);
      vi.runAllTimers();
      expect(ctx.clientToScaler(center).x).toBeCloseTo(before.x);
      expect(ctx.clientToScaler(center).y).toBeCloseTo(before.y);
    },
  );

  test("client/scaler conversions", () => {
    const expectClientScalerPt = ({
      client,
      scaler,
    }: {
      client: Pt;
      scaler: Pt;
    }) => {
      expect(ctx.clientToScaler(client)).toEqual(scaler);
      expect(ctx.scalerToClient(scaler)).toEqual(client);
    };

    ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: Box.fromRect({
        left: 10,
        top: 20,
        width: 30,
        height: 40,
      }),
      initialClipperScroll: Pt.zero(),
      scrollPaddingRatio: 1,
    });

    ctx.setScroll(new Pt(0, 0));
    expectClientScalerPt({ client: new Pt(0, 0), scaler: new Pt(-40, -60) });
    expectClientScalerPt({ client: new Pt(10, 20), scaler: new Pt(-30, -40) });
    expectClientScalerPt({ client: new Pt(40, 60), scaler: new Pt(0, 0) });
    expectClientScalerPt({ client: new Pt(100, 100), scaler: new Pt(60, 40) });
    ctx.setScroll(new Pt(30, 40));
    expectClientScalerPt({ client: new Pt(0, 0), scaler: new Pt(-10, -20) });
    expectClientScalerPt({ client: new Pt(10, 20), scaler: new Pt(0, 0) });
    expectClientScalerPt({ client: new Pt(40, 60), scaler: new Pt(30, 40) });
    expectClientScalerPt({ client: new Pt(100, 100), scaler: new Pt(90, 80) });

    ctx.scaleAtFixedPt(
      2,
      Pt.zero(),
      ctx.clipperBox().topLeft().plus(ctx.canvasPadding()),
    );
    ctx.setScroll(new Pt(0, 0));
    expectClientScalerPt({ client: new Pt(0, 0), scaler: new Pt(-20, -30) });
    expectClientScalerPt({ client: new Pt(10, 20), scaler: new Pt(-15, -20) });
    expectClientScalerPt({ client: new Pt(40, 60), scaler: new Pt(0, 0) });
    expectClientScalerPt({ client: new Pt(100, 100), scaler: new Pt(30, 20) });
    ctx.setScroll(new Pt(30, 40));
    expectClientScalerPt({ client: new Pt(0, 0), scaler: new Pt(-5, -10) });
    expectClientScalerPt({ client: new Pt(10, 20), scaler: new Pt(0, 0) });
    expectClientScalerPt({ client: new Pt(40, 60), scaler: new Pt(15, 20) });
    expectClientScalerPt({ client: new Pt(100, 100), scaler: new Pt(45, 40) });
  });
});

it("installs deferred arena geometry, restores failed camera commands and honors the Site reset barrier", () => {
  const dom = mock<DomActions>();
  const ctx = new ViewportCtx({ dom, initialArena: null, initialClipperBox: new Box(0, 0, 100, 100), initialClipperScroll: Pt.zero() });
  const original = ctx.store.getState(); const changed = vi.fn(); const stop = ctx.store.subscribe(changed);
  dom.updateCanvasPadding.mockClear(); dom.updateArenaSize.mockClear();
  try {
    expect(() => ctx.transaction(() => {
      ctx.setArena(pageArena); ctx.scaleAtMidPt(2);
      expect(ctx.store.getState().hasFrames).toBe(true); expect(ctx.scale()).toBe(2);
      expect(changed).not.toHaveBeenCalled(); expect(dom.updateCanvasPadding).not.toHaveBeenCalled(); expect(dom.scaleTo).not.toHaveBeenCalled();
      throw new Error("aborted camera");
    })).toThrow("aborted camera");
    expect(ctx.store.getState()).toBe(original); expect(ctx.arena()).toBeNull(); expect(changed).not.toHaveBeenCalled(); expect(dom.updateCanvasPadding).not.toHaveBeenCalled(); expect(dom.scaleTo).not.toHaveBeenCalled();
    ctx.transaction(() => { ctx.setArena(pageArena); });
    expect(ctx.store.getState().hasFrames).toBe(true); expect(changed).toHaveBeenCalledOnce();
    expect(() => ctx.transaction(() => { ctx.resetArena(); throw new Error("model owner replaced"); })).toThrow("model owner replaced");
    expect(ctx.arena()).toBeNull(); expect(ctx.store.getState().hasFrames).toBe(false); expect(changed).toHaveBeenCalledTimes(2);
  } finally { stop(); ctx.dispose(); }
});

it("re-applies the saved transform when returning to the same arena from null (e.g. pages overview)", () => {
  const dom = mock<DomActions>();
  dom.applyLayerTransform = undefined;
  const ctx = new ViewportCtx({
    dom,
    initialArena: pageArena,
    initialClipperBox: new Box(0, 0, 1000, 500),
    initialClipperScroll: Pt.zero(),
  });
  try {
    const savedScroll = new Pt(544, 543);
    const savedScale = 0.08;
    ctx.enqueueTransform(savedScale, savedScroll, false);
    vi.runAllTimers();
    dom.scrollTo.mockClear();
    dom.scrollBy.mockClear();
    dom.scaleTo.mockClear();

    ctx.setArena(null);
    expect(ctx.canvasPadding()).toEqual(Pt.zero());

    ctx.setArena(pageArena);
    ctx.enqueueTransform(savedScale, savedScroll, false);
    expect(dom.scaleTo).toHaveBeenCalledWith(savedScale, false);
    expect(dom.scrollTo).toHaveBeenCalledWith(savedScroll, false);
  } finally {
    ctx.dispose();
  }
});

it("skips redundant arena size and scale DOM writes during pure panTo gestures", () => {
  const dom = mock<DomActions>();
  dom.applyLayerTransform = undefined;
  const ctx = new ViewportCtx({
    dom,
    initialArena: pageArena,
    initialClipperBox: new Box(0, 0, 1000, 500),
    initialClipperScroll: Pt.zero(),
  });
  try {
    ctx.setArenaScalerSize(new Pt(11565, 6480));
    ctx.enqueueTransform(0.1, new Pt(100, 100), false);
    dom.updateArenaSize.mockClear();
    dom.scaleTo.mockClear();
    dom.scrollTo.mockClear();

    ctx.panTo(new Pt(120, 130));
    ctx.panTo(new Pt(150, 180));
    ctx.panTo(new Pt(200, 220));

    expect(dom.scrollTo).toHaveBeenCalledTimes(3);
    expect(dom.updateArenaSize).not.toHaveBeenCalled();
    expect(dom.scaleTo).not.toHaveBeenCalled();
  } finally {
    vi.runAllTimers();
    ctx.dispose();
  }
});

it("grows extra scroll padding in multi-viewport chunks to avoid repeated padding repaints while panning", () => {
  const dom = mock<DomActions>();
  dom.applyLayerTransform = undefined;
  const ctx = new ViewportCtx({
    dom,
    initialArena: pageArena,
    initialClipperBox: new Box(0, 0, 1000, 500),
    initialClipperScroll: Pt.zero(),
  });
  try {
    ctx.setArenaScalerSize(new Pt(1440, 1024));
    const initPadding = ctx.canvasPadding();
    dom.updateCanvasPadding.mockClear();

    ctx.panTo(new Pt(-100, 0));
    expect(dom.updateCanvasPadding).toHaveBeenCalledTimes(1);

    // Continued panning in the same gesture shifts target by canvasPadding delta
    // and stays within the pre-allocated 4x viewport runway without repainting padding.
    const padDelta = ctx.canvasPadding().sub(initPadding);
    ctx.panTo(new Pt(-1200, 0).plus(padDelta));
    ctx.panTo(new Pt(-2400, 0).plus(padDelta));
    expect(dom.updateCanvasPadding).toHaveBeenCalledTimes(1);
  } finally {
    vi.runAllTimers();
    ctx.dispose();
  }
});

describe("ViewportCtx decoupled layer transform (Option B)", () => {
  it("keeps zoom gestures strictly on applyLayerTransform and settles spacer/scroll once on end", () => {
    const applyLayerTransform = vi.fn();
    const dom = mock<DomActions>({ applyLayerTransform });
    const ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: new Box(0, 0, 1000, 600),
      initialClipperScroll: Pt.zero(),
    });
    try {
      ctx.setArenaScalerSize(new Pt(3000, 2000));
      dom.updateCanvasPadding.mockClear();
      dom.updateArenaSize.mockClear();
      dom.scrollTo.mockClear();
      applyLayerTransform.mockClear();

      ctx.scaleAtFixedPt(0.8, new Pt(500, 300), new Pt(500, 300));
      ctx.scaleAtFixedPt(0.6, new Pt(500, 300), new Pt(500, 300));
      ctx.scaleAtFixedPt(0.5, new Pt(500, 300), new Pt(500, 300));

      expect(ctx.isSpacerDirty()).toBe(true);
      expect(applyLayerTransform).toHaveBeenCalledTimes(3);
      expect(dom.updateCanvasPadding).not.toHaveBeenCalled();
      expect(dom.updateArenaSize).not.toHaveBeenCalled();
      expect(dom.scrollTo).not.toHaveBeenCalled();

      // Stale scroll events emitted by the old spacer during the zoom gesture are ignored.
      const virtualScroll = ctx.scroll();
      ctx.setScroll(new Pt(999, 999));
      expect(ctx.scroll().equals(virtualScroll)).toBe(true);

      // Once the gesture settles, spacer size/padding and scrollLeft/scrollTop sync exactly once.
      vi.runAllTimers();
      expect(ctx.isSpacerDirty()).toBe(false);
      expect(dom.updateArenaSize).toHaveBeenCalledTimes(1);
      expect(dom.scrollTo).toHaveBeenCalledTimes(1);
      expect(dom.scrollTo).toHaveBeenCalledWith(virtualScroll, false);
      expect(dom.updateArenaSize).toHaveBeenCalledWith(new Pt(1500, 1000));
    } finally {
      vi.runAllTimers();
      ctx.dispose();
    }
  });

  it("handles mid-zoom scrollBy without flushing spacer DOM early", () => {
    const applyLayerTransform = vi.fn();
    const dom = mock<DomActions>({ applyLayerTransform });
    const ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: new Box(0, 0, 1000, 600),
      initialClipperScroll: Pt.zero(),
    });
    try {
      ctx.setArenaScalerSize(new Pt(2000, 1500));
      dom.updateCanvasPadding.mockClear();
      dom.updateArenaSize.mockClear();
      dom.scrollTo.mockClear();
      dom.scrollBy.mockClear();
      applyLayerTransform.mockClear();

      ctx.scaleAtMidPt(0.5);
      const scrollAfterZoom = ctx.scroll();
      ctx.scrollBy(new Pt(40, 25));

      expect(ctx.isSpacerDirty()).toBe(true);
      expect(dom.scrollBy).not.toHaveBeenCalled();
      expect(dom.updateArenaSize).not.toHaveBeenCalled();
      expect(ctx.scroll().equals(scrollAfterZoom.moveBy(40, 25))).toBe(true);

      ctx.flushPendingSpacer();
      expect(ctx.isSpacerDirty()).toBe(false);
      expect(dom.scrollTo).toHaveBeenCalledWith(ctx.scroll(), false);
    } finally {
      vi.runAllTimers();
      ctx.dispose();
    }
  });

  it("drops pending spacer without flushing a wasted scrollTo when switching arenas", () => {
    const applyLayerTransform = vi.fn();
    const dom = mock<DomActions>({ applyLayerTransform });
    const ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: new Box(0, 0, 1000, 600),
      initialClipperScroll: Pt.zero(),
    });
    try {
      ctx.setArenaScalerSize(new Pt(2000, 1500));
      dom.scrollTo.mockClear();
      dom.updateArenaSize.mockClear();
      ctx.scaleAtMidPt(0.5);
      expect(ctx.isSpacerDirty()).toBe(true);

      ctx.setArena(emptyArena);
      expect(ctx.isSpacerDirty()).toBe(false);
      expect(dom.scrollTo).not.toHaveBeenCalled();
    } finally {
      vi.runAllTimers();
      ctx.dispose();
    }
  });

  it("initializes spacer immediately on the first transform after switching to an arena", () => {
    const applyLayerTransform = vi.fn();
    const dom = mock<DomActions>({ applyLayerTransform });
    const ctx = new ViewportCtx({
      dom,
      initialArena: emptyArena,
      initialClipperBox: new Box(0, 0, 1000, 600),
      initialClipperScroll: Pt.zero(),
    });
    try {
      ctx.setArena(pageArena);
      dom.updateArenaSize.mockClear();
      dom.scrollTo.mockClear();

      ctx.enqueueTransform(0.25, new Pt(120, 80), false);
      expect(ctx.isSpacerDirty()).toBe(false);
      expect(dom.scrollTo).toHaveBeenCalledWith(new Pt(120, 80), false);

      ctx.setArenaScalerSize(new Pt(2000, 1500));
      expect(dom.updateArenaSize).toHaveBeenCalledWith(new Pt(500, 375));
    } finally {
      vi.runAllTimers();
      ctx.dispose();
    }
  });

  it("keeps the canvas anchored when resizing clipper mid-zoom", () => {
    const applyLayerTransform = vi.fn();
    const dom = mock<DomActions>({ applyLayerTransform });
    const ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: new Box(0, 0, 1000, 600),
      initialClipperScroll: Pt.zero(),
    });
    try {
      ctx.setArenaScalerSize(new Pt(2000, 1500));
      ctx.scaleAtMidPt(0.5);
      expect(ctx.isSpacerDirty()).toBe(true);
      const beforeTranslate = applyLayerTransform.mock.calls.at(-1)?.[0] as Pt;
      dom.updateCanvasPadding.mockClear();

      ctx.setClipperBox(new Box(0, 0, 800, 600));
      expect(ctx.isSpacerDirty()).toBe(true);
      expect(dom.updateCanvasPadding).not.toHaveBeenCalled();
      const afterTranslate = applyLayerTransform.mock.calls.at(-1)?.[0] as Pt;
      expect(afterTranslate.equals(beforeTranslate)).toBe(true);
    } finally {
      vi.runAllTimers();
      ctx.dispose();
    }
  });

  it("avoids a 1-frame layer jump when padding grows on pan edge expansion", () => {
    const applyLayerTransform = vi.fn();
    const dom = mock<DomActions>({ applyLayerTransform });
    const ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: new Box(0, 0, 1000, 600),
      initialClipperScroll: Pt.zero(),
    });
    try {
      ctx.setArenaScalerSize(new Pt(2000, 1500));
      const beforeTranslate = applyLayerTransform.mock.calls.at(-1)?.[0] as Pt;
      applyLayerTransform.mockClear();
      dom.scrollBy.mockClear();

      ctx.scrollBy(new Pt(-50, 0));
      expect(dom.scrollBy).toHaveBeenCalledTimes(2);
      // Layer translate must NOT jump by the extraPadding chunk before the DOM scroll event arrives.
      const lastCall = applyLayerTransform.mock.calls.at(-1);
      if (lastCall) {
        expect((lastCall[0] as Pt).equals(beforeTranslate)).toBe(true);
      }
    } finally {
      vi.runAllTimers();
      ctx.dispose();
    }
  });

  it("snaps DOM scroll during smooth GPU transitions without cancelling the CSS transition", () => {
    const applyLayerTransform = vi.fn();
    const dom = mock<DomActions>({ applyLayerTransform });
    const ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: new Box(0, 0, 1000, 600),
      initialClipperScroll: Pt.zero(),
    });
    try {
      ctx.setArenaScalerSize(new Pt(2000, 1500));
      dom.scrollTo.mockClear();
      applyLayerTransform.mockClear();

      ctx.enqueueTransform(0.5, new Pt(300, 200), true);
      expect(ctx.isSpacerDirty()).toBe(false);
      expect(dom.scrollTo).toHaveBeenCalledWith(new Pt(300, 200), false);
      expect(applyLayerTransform).toHaveBeenCalledTimes(1);
      expect(applyLayerTransform.mock.calls[0]?.[2]).toBe(true);

      // Browser acknowledgement scroll (rounded to integer) must not wipe transition.
      ctx.setScroll(new Pt(300, 200));
      expect(applyLayerTransform).toHaveBeenCalledTimes(1);
    } finally {
      vi.runAllTimers();
      ctx.dispose();
    }
  });

  it("releases distant scroll space when zooming back and keeps the pointer anchored", () => {
    const applyLayerTransform = vi.fn();
    const dom = mock<DomActions>({ applyLayerTransform });
    let domScroll = Pt.zero();
    dom.scrollTo.mockImplementation((pt) => {
      domScroll = pt;
      setTimeout(() => ctx.setScroll(domScroll));
    });
    dom.scrollBy.mockImplementation((delta) => {
      domScroll = domScroll.plus(delta);
      setTimeout(() => ctx.setScroll(domScroll));
    });
    const ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: new Box(0, 0, 1000, 500),
      initialClipperScroll: Pt.zero(),
    });
    try {
      ctx.setArenaScalerSize(new Pt(3000, 2000));
      const padding = ctx.canvasPadding();
      ctx.panTo(new Pt(-2_000_000, -1_000_000));
      vi.runAllTimers();
      expect(ctx.canvasPadding().x).toBeGreaterThan(2_000_000);

      const pointer = new Pt(650, 200);
      const target = new Pt(900, 750);
      ctx.scaleAtFixedPt(1.25, target, pointer);
      expect(ctx.isSpacerDirty()).toBe(true);
      expect(ctx.scalerToClient(target)).toEqual(pointer);

      vi.runAllTimers();
      expect(ctx.isSpacerDirty()).toBe(false);
      expect(ctx.scalerToClient(target)).toEqual(pointer);
      expect(ctx.canvasPadding()).toEqual(padding);
    } finally {
      vi.runAllTimers();
      ctx.dispose();
    }
  });

  it("uses the actual clamped scrollBy delta when padding shrinks at scroll origin", () => {
    const applyLayerTransform = vi.fn();
    const dom = mock<DomActions>({ applyLayerTransform });
    dom.scrollBy.mockImplementation(() => Pt.zero());
    const ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: new Box(0, 0, 1000, 600),
      initialClipperScroll: Pt.zero(),
    });
    try {
      ctx.setArenaScalerSize(new Pt(2000, 1500));
      applyLayerTransform.mockClear();
      dom.scrollBy.mockClear();

      ctx.setClipperBox(new Box(0, 0, 800, 600));
      expect(dom.scrollBy).toHaveBeenCalledTimes(1);
      const nextPadding = ctx.canvasPadding();
      const lastTranslate = applyLayerTransform.mock.calls.at(-1)?.[0] as Pt;
      // Scroll remained clamped at (0, 0), so translate must equal nextPadding - (0, 0).
      expect(lastTranslate.equals(nextPadding)).toBe(true);
    } finally {
      vi.runAllTimers();
      ctx.dispose();
    }
  });

  it("reconciles virtual scroll with clamped DOM scroll when flushing a dirty spacer", () => {
    const applyLayerTransform = vi.fn();
    const dom = mock<DomActions>({ applyLayerTransform });
    dom.scrollTo.mockImplementation((pt) => new Pt(Math.max(0, pt.x), Math.max(0, pt.y)));
    const ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: new Box(0, 0, 1000, 600),
      initialClipperScroll: Pt.zero(),
    });
    try {
      ctx.setArenaScalerSize(new Pt(2000, 1500));
      ctx.scaleAtMidPt(0.5);
      expect(ctx.isSpacerDirty()).toBe(true);

      // Simulate shrinking the viewport mid-zoom while scrollLeft is clamped at 0.
      ctx.setClipperBox(new Box(0, 0, 400, 600));
      expect(ctx.scroll().x).toBeLessThan(0);

      applyLayerTransform.mockClear();
      ctx.flushPendingSpacer();
      expect(ctx.isSpacerDirty()).toBe(false);
      expect(ctx.scroll().x).toBe(0);
      const settledTranslate = applyLayerTransform.mock.calls.at(-1)?.[0] as Pt;
      expect(settledTranslate.equals(ctx.canvasPadding().sub(ctx.scroll()))).toBe(true);
    } finally {
      vi.runAllTimers();
      ctx.dispose();
    }
  });

  it("toggles setTransforming during pan/zoom gestures and moves layer synchronously on pan", () => {
    const applyLayerTransform = vi.fn();
    const setTransforming = vi.fn();
    const dom = mock<DomActions>({ applyLayerTransform, setTransforming });
    dom.scrollBy.mockImplementation((delta) => delta);
    const ctx = new ViewportCtx({
      dom,
      initialArena: pageArena,
      initialClipperBox: new Box(0, 0, 1000, 600),
      initialClipperScroll: Pt.zero(),
    });
    try {
      ctx.setArenaScalerSize(new Pt(2000, 1500));
      applyLayerTransform.mockClear();
      setTransforming.mockClear();

      ctx.scrollBy(new Pt(40, 25));
      expect(setTransforming).toHaveBeenCalledWith(true);
      expect(applyLayerTransform).toHaveBeenCalledTimes(1);
      const panTranslate = applyLayerTransform.mock.calls[0]?.[0] as Pt;
      expect(panTranslate.equals(ctx.canvasPadding().sub(new Pt(40, 25)))).toBe(true);

      // Sync scroll helper moves layer immediately and skips duplicate update during smooth transitions.
      applyLayerTransform.mockClear();
      ctx.syncLayerToScroll(new Pt(60, 40));
      expect(applyLayerTransform).toHaveBeenCalledTimes(1);
      expect((applyLayerTransform.mock.calls[0]?.[0] as Pt).equals(ctx.canvasPadding().sub(new Pt(60, 40)))).toBe(true);

      setTransforming.mockClear();
      vi.runAllTimers();
      expect(setTransforming).toHaveBeenCalledWith(false);
    } finally {
      vi.runAllTimers();
      ctx.dispose();
    }
  });
});
