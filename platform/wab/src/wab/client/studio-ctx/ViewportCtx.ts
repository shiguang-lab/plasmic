import { AnyArena, getArenaFrames } from "@/wab/shared/Arenas";
import { restrictBetweenInclusive } from "@/wab/shared/common";
import type { ModelChange } from "@/wab/shared/core/observable-model";
import { Box, Pt, Transformable } from "@/wab/shared/geom";
import debounce from "lodash/debounce";
import { shallow } from "zustand/shallow";
import { createStore, type StoreApi } from "zustand/vanilla";

const MIN_SCALE = 0.02;
const MAX_SCALE = 256;

export interface DomActions {
  updateCanvasPadding: (padding: Pt) => void;
  updateArenaSize: (arenaSize: Pt) => void;
  scaleTo: (scale: number, smooth: boolean) => void;
  scrollTo: (scroll: Pt, smooth: boolean) => Pt | void;
  scrollBy: (scroll: Pt, smooth: boolean) => Pt | void;
  /**
   * Optional decoupled-layer transform (Option B): moves and scales the
   * artboard layer strictly via GPU `translate3d + scale`, keeping the
   * `<Scrollbar>` spacer and native `scrollLeft/scrollTop` decoupled during
   * zoom gestures.
   */
  applyLayerTransform?: (translate: Pt, scale: number, smooth: boolean) => void;
  /**
   * Optional gesture-scoped layer promotion hint: toggled on only while a
   * pan/zoom gesture is active so Chromium scales the cached texture instead
   * of re-rasterizing every iframe node per wheel tick, then cleared on settle.
   */
  setTransforming?: (isTransforming: boolean) => void;
}

interface Transform {
  arenaSize: Pt;
  canvasPadding: Pt;
  scale: number;
  scroll: Pt;
  smooth: boolean;
}

export interface ViewportSnapshot {
  readonly scale: number;
  readonly scroll: Pt;
  readonly clipperBox: Box;
  readonly arenaScalerSize: Pt;
  readonly arenaSize: Pt;
  readonly canvasPadding: Pt;
  readonly visibleScalerBox: Box;
  readonly isTransforming: boolean;
  readonly hasFrames: boolean;
  readonly extraPadding: Pt;
}

function shareGeometry<T extends { equals(other: T): boolean }>(
  before: T,
  next: T,
): T {
  if (before.equals(next)) {
    return before;
  }
  Object.freeze(next);
  return next;
}

function freezeGeometry<T extends Pt | Box>(value: T): T {
  Object.freeze(value);
  return value;
}

/** Canvas geometry is published once per command, independently of model writes. */
export class ViewportCtx {
  private readonly dom: DomActions;
  private readonly arenaPaddingToClipperRatio: number;
  private currentArena: AnyArena | null;
  private disposed = false;
  private lastTransform: Transform | undefined;
  private pendingTransform: Transform | undefined;
  private lastDomArenaSize: Pt | undefined;
  private lastDomPadding: Pt | undefined;
  private lastDomScale: number | undefined;
  private lastDomSmooth: boolean | undefined;
  private lastDomTranslate: Pt | undefined;
  private lastDomTransforming = false;
  private spacerDirty = false;
  private readonly state: StoreApi<ViewportSnapshot>;
  private snapshot: ViewportSnapshot;
  private publicationDepth = 0;
  private arenaLifetime = {};
  readonly store: Pick<
    StoreApi<ViewportSnapshot>,
    "getState" | "getInitialState" | "subscribe"
  >;
  private readonly stopDom: () => void;

  constructor(opts: {
    dom: DomActions;
    initialArena: AnyArena | null;
    initialClipperBox: Box;
    initialClipperScroll: Pt;
    scrollPaddingRatio?: number;
  }) {
    this.dom = opts.dom;
    this.currentArena = opts.initialArena;
    this.arenaPaddingToClipperRatio = opts.scrollPaddingRatio ?? 0.95;
    const initial: ViewportSnapshot = {
      scale: 1,
      scroll: Object.freeze(
        new Pt(opts.initialClipperScroll.x, opts.initialClipperScroll.y),
      ),
      clipperBox: freezeGeometry(Box.fromRect(opts.initialClipperBox.rect())),
      arenaScalerSize: Object.freeze(Pt.zero()),
      arenaSize: Object.freeze(Pt.zero()),
      canvasPadding: Object.freeze(Pt.zero()),
      visibleScalerBox: freezeGeometry(Box.zero()),
      isTransforming: false,
      hasFrames: getArenaFrames(opts.initialArena).length > 0,
      extraPadding: Object.freeze(Pt.zero()),
    };
    Object.freeze(initial);
    this.state = createStore<ViewportSnapshot>(() =>
      this.derive(initial, initial),
    );
    this.snapshot = this.state.getState();
    this.store = {
      getState: () => this.snapshot,
      getInitialState: this.state.getInitialState,
      subscribe: this.state.subscribe,
    };
    this.updateDom(this.snapshot);
    this.stopDom = this.state.subscribe((next, previous) =>
      this.updateDom(next, previous),
    );
  }

  dispose = () => {
    this.disposed = true;
    this.debouncedUnsetIsTransforming.cancel();
    this.syncDomTransforming(false);
    this.stopDom();
  };

  arena = () => this.currentArena;
  setArena = (arena: AnyArena | null) => {
    if (this.disposed) {
      return;
    }
    if (this.currentArena !== arena) {
      this.pendingTransform = undefined;
      this.lastTransform = undefined;
      this.lastDomArenaSize = undefined;
      this.lastDomPadding = undefined;
      this.lastDomScale = undefined;
      this.lastDomSmooth = undefined;
      this.lastDomTranslate = undefined;
      this.syncDomTransforming(false);
      this.spacerDirty = false;
    }
    this.currentArena = arena;
    this.syncArenaFrames();
  };
  /** Replacing the Site must not restore a departed arena from an old savepoint. */
  resetArena() {
    this.arenaLifetime = {}; this.pendingTransform = undefined; this.lastTransform = undefined;
    this.lastDomArenaSize = undefined; this.lastDomPadding = undefined; this.lastDomScale = undefined; this.lastDomSmooth = undefined;
    this.lastDomTranslate = undefined; this.spacerDirty = false;
    this.setArena(null);
  }
  /** Called explicitly after model transactions that can change arena membership. */
  syncArenaFrames = (changes?: readonly ModelChange[]) => {
    if (
      changes &&
      !changes.some(
        ({ changeNode, path }) =>
          [
            "children",
            "matrix",
            "customMatrix",
            "_focusedFrame",
            "rows",
            "cols",
            "frame",
          ].includes(changeNode.field) &&
          (changeNode.inst === this.currentArena ||
            path?.some(({ inst }) => inst === this.currentArena)),
      )
    ) {
      return;
    }
    this.commit({ hasFrames: getArenaFrames(this.currentArena).length > 0 });
  };
  scale = () => this.snapshot.scale;
  scroll = () => this.snapshot.scroll;
  clipperBox = () => this.snapshot.clipperBox;
  arenaScalerSize = () => this.snapshot.arenaScalerSize;
  arenaSize = () => this.snapshot.arenaSize;
  canvasPadding = () => this.snapshot.canvasPadding;
  visibleScalerBox = () => this.snapshot.visibleScalerBox;
  isTransforming = () => this.snapshot.isTransforming;

  isSpacerDirty = () => this.spacerDirty;

  /** Scroll events acknowledge the DOM position; commands never fake that event. */
  setScroll = (scroll: Pt) => {
    if (this.spacerDirty) {
      // Ignore stale scroll events emitted while a zoom gesture owns the layer transform.
      return;
    }
    this.commit({ scroll });
  };
  setClipperBox = (clipperBox: Box) => {
    if (this.disposed) {
      return;
    }
    if (this.dom.applyLayerTransform && this.spacerDirty) {
      const previous = this.snapshot;
      const resized = this.derive(previous, { ...previous, clipperBox });
      const paddingDelta = resized.canvasPadding.sub(previous.canvasPadding);
      if (!paddingDelta.equals(Pt.zero())) {
        this.commit({
          clipperBox,
          scroll: previous.scroll.plus(paddingDelta),
        });
        return;
      }
    }
    this.commit({ clipperBox });
  };
  setArenaScalerSize = (arenaScalerSize: Pt) =>
    this.commit({ arenaScalerSize });

  /** Synchronously repositions the decoupled canvas layer during native scroll without triggering React subscribers. */
  syncLayerToScroll = (scroll: Pt) => {
    if (
      this.disposed ||
      this.spacerDirty ||
      this.lastDomSmooth ||
      !this.dom.applyLayerTransform
    ) {
      return;
    }
    this.syncLayerTransform({ ...this.snapshot, scroll }, false);
  };

  private syncDomTransforming(isTransforming: boolean) {
    if (this.lastDomTransforming !== isTransforming) {
      this.lastDomTransforming = isTransforming;
      this.dom.setTransforming?.(isTransforming);
    }
  }

  flushPendingSpacer = () => {
    if (this.disposed || !this.spacerDirty || !this.dom.applyLayerTransform) {
      return;
    }
    this.spacerDirty = false;
    const state = this.snapshot;
    this.syncSpacerDom(state);
    const appliedScroll = this.dom.scrollTo(state.scroll, false);
    if (appliedScroll && !appliedScroll.equals(state.scroll)) {
      this.commit({ scroll: appliedScroll });
      return;
    }
    this.syncLayerTransform(state, false);
  };

  private debouncedUnsetIsTransforming = debounce(() => {
    this.flushPendingSpacer();
    this.commit({ isTransforming: false });
  }, 200);

  private derive(
    previous: ViewportSnapshot,
    input: ViewportSnapshot,
  ): ViewportSnapshot {
    const scroll = shareGeometry(previous.scroll, input.scroll);
    const clipperBox = shareGeometry(previous.clipperBox, input.clipperBox);
    const arenaScalerSize = shareGeometry(
      previous.arenaScalerSize,
      input.arenaScalerSize,
    );
    const extraPadding = shareGeometry(
      previous.extraPadding,
      input.extraPadding,
    );
    const canvasPadding = shareGeometry(
      previous.canvasPadding,
      input.hasFrames
        ? new Pt(
            clipperBox.width() * this.arenaPaddingToClipperRatio,
            clipperBox.height() * this.arenaPaddingToClipperRatio,
          )
            .plus(extraPadding)
            .round()
        : Pt.zero(),
    );
    const topLeft = scroll.sub(canvasPadding);
    const next: ViewportSnapshot = {
      ...input,
      scroll,
      clipperBox,
      arenaScalerSize,
      extraPadding,
      canvasPadding,
      arenaSize: shareGeometry(
        previous.arenaSize,
        arenaScalerSize.scale(input.scale),
      ),
      visibleScalerBox: shareGeometry(
        previous.visibleScalerBox,
        new Box(
          topLeft.y,
          topLeft.x,
          clipperBox.width(),
          clipperBox.height(),
        ).scale(1 / input.scale),
      ),
    };
    return shallow(previous, next) ? previous : Object.freeze(next);
  }

  private commit(input: Partial<ViewportSnapshot>, transform?: Transform) {
    if (this.disposed) {
      return;
    }
    const previous = this.snapshot;
    const next = this.derive(previous, { ...previous, ...input });
    const old = this.lastTransform;
    if (
      transform &&
      (!old ||
        old.scale !== transform.scale ||
        !old.scroll.equals(transform.scroll) ||
        !old.canvasPadding.equals(transform.canvasPadding) ||
        old.smooth !== transform.smooth)
    ) {
      this.pendingTransform = transform;
      this.lastTransform = transform;
    }
    if (next !== previous) { this.snapshot = next; }
    this.publishCommit();
  }

  deferPublication<Result>(command: () => Result): Result {
    this.publicationDepth++;
    try { return command(); }
    finally { this.publicationDepth--; this.publishCommit(); }
  }

  transaction<Result>(command: () => Result): Result {
    return this.deferPublication(() => {
    const checkpoint = { snapshot: this.snapshot, arena: this.currentArena, lastTransform: this.lastTransform, pendingTransform: this.pendingTransform, lifetime: this.arenaLifetime };
    try { return command(); }
    catch (error) {
      if (!this.disposed && checkpoint.lifetime === this.arenaLifetime) {
        this.snapshot = checkpoint.snapshot; this.currentArena = checkpoint.arena;
        this.lastTransform = checkpoint.lastTransform; this.pendingTransform = checkpoint.pendingTransform;
      }
      throw error;
    }
      });
  }

  publishCommit() {
    if (this.disposed || this.publicationDepth) { return; }
    const previous = this.state.getState();
    if (this.snapshot !== previous) {
      // The DOM listener is registered before external subscribers.
      this.state.setState(this.snapshot, true);
    } else if (this.pendingTransform) { this.updateDom(this.snapshot, previous); }
  }

  private syncSpacerDom(state: ViewportSnapshot, arenaSize = state.arenaSize, canvasPadding = state.canvasPadding) {
    if (!this.lastDomPadding || !this.lastDomPadding.equals(canvasPadding)) {
      this.lastDomPadding = canvasPadding;
      this.dom.updateCanvasPadding(canvasPadding);
    }
    if (!this.lastDomArenaSize || !this.lastDomArenaSize.equals(arenaSize)) {
      this.lastDomArenaSize = arenaSize;
      this.dom.updateArenaSize(arenaSize);
    }
  }

  private syncLayerTransform(state: ViewportSnapshot, smooth: boolean) {
    if (!this.dom.applyLayerTransform) {
      return;
    }
    const translate = state.canvasPadding.sub(state.scroll);
    if (
      !this.lastDomTranslate ||
      !this.lastDomTranslate.equals(translate) ||
      this.lastDomScale !== state.scale ||
      this.lastDomSmooth !== smooth
    ) {
      this.lastDomTranslate = translate;
      this.lastDomScale = state.scale;
      this.lastDomSmooth = smooth;
      this.dom.applyLayerTransform(translate, state.scale, smooth);
    }
  }

  private shouldDecoupleZoom(
    previous: ViewportSnapshot | undefined,
    nextScale: number,
    nextHasFrames: boolean,
    smooth: boolean,
  ) {
    return Boolean(
      this.dom.applyLayerTransform &&
        previous &&
        this.lastDomArenaSize &&
        (this.lastDomArenaSize.x > 0 || this.lastDomArenaSize.y > 0) &&
        previous.hasFrames &&
        nextHasFrames &&
        !smooth &&
        nextScale !== previous.scale,
    );
  }

  private updateDom(next: ViewportSnapshot, previous?: ViewportSnapshot) {
    const transform = this.pendingTransform;
    this.pendingTransform = undefined;
    if (this.dom.applyLayerTransform) {
      this.syncDomTransforming(next.isTransforming);
      if (transform) {
        const isZoomGesture =
          next.isTransforming &&
          this.shouldDecoupleZoom(
            previous,
            transform.scale,
            next.hasFrames,
            transform.smooth,
          );
        if (isZoomGesture) {
          // Keep zoom gestures strictly on the GPU compositor layer: defer
          // spacer size/padding and native scrollLeft/scrollTop updates until
          // the gesture settles or the user interacts with the scrollbar.
          this.spacerDirty = true;
          this.syncLayerTransform(next, false);
          return;
        }
        this.spacerDirty = false;
        this.syncSpacerDom(next, transform.arenaSize, transform.canvasPadding);
        this.syncLayerTransform(
          { ...next, scroll: transform.scroll },
          transform.smooth,
        );
        // Let the GPU CSS transition own smooth animations; snapping the
        // decoupled scroll spacer avoids native smooth-scroll events cancelling it.
        this.dom.scrollTo(transform.scroll, false);
        return;
      }
      if (this.spacerDirty) {
        this.syncLayerTransform(next, false);
        return;
      }
      const paddingChanged =
        !previous || next.canvasPadding !== previous.canvasPadding;
      const arenaSizeChanged =
        !previous || next.arenaSize !== previous.arenaSize;
      const scaleChanged = !previous || next.scale !== previous.scale;
      if (
        !paddingChanged &&
        !arenaSizeChanged &&
        !scaleChanged &&
        this.lastDomSmooth &&
        this.lastTransform &&
        Math.abs(next.scroll.x - this.lastTransform.scroll.x) <= 1 &&
        Math.abs(next.scroll.y - this.lastTransform.scroll.y) <= 1
      ) {
        // Ignore the DOM scroll acknowledgement for an active smooth GPU transition.
        return;
      }
      let effectiveState = next;
      if (paddingChanged || arenaSizeChanged) {
        this.syncSpacerDom(next);
        if (previous && paddingChanged) {
          const paddingDelta = next.canvasPadding.sub(previous.canvasPadding);
          const appliedDelta =
            this.dom.scrollBy(paddingDelta, false) ?? paddingDelta;
          // Match the actual (clamped) synchronous scrollBy offset so the canvas
          // layer does not drift when scrollLeft/scrollTop hits 0 or maxScroll.
          effectiveState = { ...next, scroll: next.scroll.plus(appliedDelta) };
        }
      }
      this.syncLayerTransform(effectiveState, false);
      return;
    }
    const paddingChanged =
      !previous || next.canvasPadding !== previous.canvasPadding;
    if (paddingChanged) {
      this.lastDomPadding = next.canvasPadding;
      this.dom.updateCanvasPadding(next.canvasPadding);
    }
    if (transform) {
      if (
        !this.lastDomArenaSize ||
        !this.lastDomArenaSize.equals(transform.arenaSize)
      ) {
        this.lastDomArenaSize = transform.arenaSize;
        this.dom.updateArenaSize(transform.arenaSize);
      }
      if (
        this.lastDomScale !== transform.scale ||
        this.lastDomSmooth !== transform.smooth
      ) {
        this.lastDomScale = transform.scale;
        this.lastDomSmooth = transform.smooth;
        this.dom.scaleTo(transform.scale, transform.smooth);
      }
      this.dom.scrollTo(transform.scroll, transform.smooth);
    } else if (paddingChanged || next.arenaSize !== previous?.arenaSize) {
      if (previous && paddingChanged) {
        this.dom.scrollBy(
          next.canvasPadding.sub(previous.canvasPadding),
          false,
        );
      }
      if (
        !this.lastDomArenaSize ||
        !this.lastDomArenaSize.equals(next.arenaSize)
      ) {
        this.lastDomArenaSize = next.arenaSize;
        this.dom.updateArenaSize(next.arenaSize);
      }
    }
  }

  private scrollSpaceGrowth(target: Pt, state: ViewportSnapshot): Pt {
    if (!state.hasFrames) {
      return Pt.zero();
    }
    const clipper = state.clipperBox.size();
    // Grow by several viewports at once so panning across empty canvas does not
    // repeatedly mutate canvas.style.padding (which triggers Paint + Layerize).
    const chunkX = clipper.x * 4;
    const chunkY = clipper.y * 4;
    const limit = state.arenaSize
      .plus(state.canvasPadding.scale(2))
      .sub(clipper);
    return new Pt(
      target.x < 0
        ? Math.max(chunkX, -target.x)
        : target.x > limit.x
          ? Math.max(chunkX, target.x - limit.x)
          : 0,
      target.y < 0
        ? Math.max(chunkY, -target.y)
        : target.y > limit.y
          ? Math.max(chunkY, target.y - limit.y)
          : 0,
    );
  }

  private transform(scale: number, scroll: Pt, smooth: boolean) {
    if (this.disposed) {
      return;
    }
    this.debouncedUnsetIsTransforming();
    const previous = this.snapshot;
    // An instant zoom can rebase the scroll origin in the same DOM update.
    // Keep only the extra space needed to reach the new focal point.
    const rebase = previous.hasFrames && !smooth && scale !== previous.scale;
    const target = rebase ? scroll.sub(previous.extraPadding) : scroll;
    const scaled = this.derive(previous, {
      ...previous,
      scale,
      extraPadding: rebase ? Pt.zero() : previous.extraPadding,
      isTransforming: true,
    });
    const growth = this.scrollSpaceGrowth(target, scaled);
    const nextScroll = target.plus(growth);
    const isDecoupledZoom = this.shouldDecoupleZoom(
      previous,
      scale,
      scaled.hasFrames,
      smooth,
    );
    const next = this.derive(previous, {
      ...scaled,
      ...(isDecoupledZoom ? { scroll: nextScroll } : undefined),
      extraPadding: scaled.extraPadding.plus(growth),
    });
    this.commit(next, {
      scale,
      scroll: nextScroll,
      smooth,
      canvasPadding: next.canvasPadding,
      arenaSize: next.arenaSize,
    });
  }

  enqueueTransform = (scale: number, scroll: Pt, smooth: boolean) =>
    this.transform(scale, scroll, smooth);
  scrollBy = (delta: Pt, opts?: { smooth: boolean }) => {
    if (this.disposed) {
      return;
    }
    this.debouncedUnsetIsTransforming();
    const state = this.snapshot;
    const targetScroll = state.scroll.plus(delta);
    const growth = this.scrollSpaceGrowth(targetScroll, state);
    if (this.dom.applyLayerTransform && this.spacerDirty) {
      this.commit({
        isTransforming: true,
        scroll: targetScroll.plus(growth),
        extraPadding: state.extraPadding.plus(growth),
      });
      return;
    }
    if (
      this.dom.applyLayerTransform &&
      !opts?.smooth &&
      growth.equals(Pt.zero())
    ) {
      const appliedDelta = this.dom.scrollBy(delta, false) ?? delta;
      this.commit({
        isTransforming: true,
        scroll: state.scroll.plus(appliedDelta),
      });
      return;
    }
    this.commit({
      isTransforming: true,
      extraPadding: state.extraPadding.plus(growth),
    });
    this.dom.scrollBy(delta, opts?.smooth ?? false);
  };
  panTo = (target: Pt) => this.transform(this.scale(), target, false);
  scrollTo = (target: Pt, opts?: { smooth: boolean }) =>
    this.transform(this.scale(), target, opts?.smooth ?? false);

  /**
   * Scale the viewport at a fixed point.
   *
   * The fixed point should have the same client and scaler point before and after scaling.
   */
  scaleAtFixedPt = (
    scale: number,
    scalerPt: Pt,
    clientPt: Pt,
    opts?: {
      smooth?: boolean;
    },
  ) => {
    const { smooth = false } = opts ?? {};
    const newScale = restrictBetweenInclusive(scale, MIN_SCALE, MAX_SCALE);
    const newScroll = this.clipperBox()
      .topLeft()
      .plus(this.canvasPadding())
      .sub(clientPt)
      .plus(scalerPt.scale(newScale));
    this.enqueueTransform(newScale, newScroll, smooth);
  };

  /**
   * Scale the viewport at the viewport midpoint.
   */
  scaleAtMidPt = (
    scale: number,
    opts?: {
      minScale?: number;
      maxScale?: number;
      smooth?: boolean;
    },
  ) => {
    const scalerPt = this.visibleScalerBox().midpt();
    const clientPt = this.scalerToClient(scalerPt);
    return this.scaleAtFixedPt(scale, scalerPt, clientPt, opts);
  };

  /**
   * Zooms (scale + scroll) to fit a scaler box in the center of the viewport
   * with the specified padding in client pixels.
   */
  zoomToScalerBox = (
    scalerBox: Box,
    opts?: {
      minScale?: number;
      maxScale?: number;
      minPadding?:
        | number
        | {
            left?: number;
            right?: number;
            top?: number;
            bottom?: number;
          };
      ignoreHeight?: boolean;
      smooth?: boolean;
    },
  ) => {
    const {
      minScale = 0,
      maxScale = Number.POSITIVE_INFINITY,
      minPadding = 0,
      ignoreHeight = false,
      smooth = false,
    } = opts ?? {};
    const minLeftPadding =
      typeof minPadding === "number" ? minPadding : (minPadding.left ?? 0);
    const minRightPadding =
      typeof minPadding === "number" ? minPadding : (minPadding.right ?? 0);
    const minTopPadding =
      typeof minPadding === "number" ? minPadding : (minPadding.top ?? 0);
    const minBottomPadding =
      typeof minPadding === "number" ? minPadding : (minPadding.bottom ?? 0);

    const clipperBox = this.clipperBox();
    const maxClientWidth =
      clipperBox.width() - minLeftPadding - minRightPadding;
    const maxClientHeight =
      clipperBox.height() - minTopPadding - minBottomPadding;
    const newScale = restrictBetweenInclusive(
      restrictBetweenInclusive(
        ignoreHeight
          ? maxClientWidth / scalerBox.width()
          : Math.min(
              maxClientWidth / scalerBox.width(),
              maxClientHeight / scalerBox.height(),
            ),
        minScale,
        maxScale,
      ),
      MIN_SCALE,
      MAX_SCALE,
    );

    const leftPadding =
      minLeftPadding +
      Math.max(0, (maxClientWidth - scalerBox.width() * newScale) / 2);
    const topPadding =
      minTopPadding +
      (ignoreHeight
        ? 0
        : Math.max(0, (maxClientHeight - scalerBox.height() * newScale) / 2));

    const newScroll = this.canvasPadding()
      .plus(scalerBox.topLeft().scale(newScale))
      .moveBy(-leftPadding, -topPadding);

    this.enqueueTransform(newScale, newScroll, smooth);
  };

  /**
   * Converts a scaler pt/box to a client pt/box.
   *
   * A scaler pt is a point in the scaler, without scaling.
   * A client pt is a point in the top most window's viewport.
   */
  scalerToClient<T extends Transformable<T>>(scaler: T): T {
    return scaler
      .scale(this.scale())
      .plus(this.clipperBox().topLeft())
      .plus(this.canvasPadding())
      .sub(this.scroll());
  }

  /**
   * Converts a client pt/box to a scaler pt/box.
   *
   * A client point is a point in the top most window's viewport.
   * A scaler point is a point in the scaler, without scaling.
   */
  clientToScaler<T extends Transformable<T>>(client: T): T {
    return client
      .plus(this.scroll())
      .sub(this.canvasPadding())
      .sub(this.clipperBox().topLeft())
      .scale(1 / this.scale());
  }
}
