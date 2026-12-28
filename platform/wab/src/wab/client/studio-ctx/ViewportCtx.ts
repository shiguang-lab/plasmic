import { AnyArena, getArenaFrames } from "@/wab/shared/Arenas";
import { restrictBetweenInclusive } from "@/wab/shared/common";
import type { ModelChange } from "@/wab/shared/core/observable-model";
import { Box, Pt, Transformable } from "@/wab/shared/geom";
import debounce from "lodash/debounce";
import { shallow } from "zustand/shallow";
import { createStore, type StoreApi } from "zustand/vanilla";

const MIN_SCALE = 0.02;
const MAX_SCALE = 256;
const MAX_RECENT_DOM_SCROLLS = 8;
const SCROLL_LIMIT_MARGIN_PX = 2;

export interface DomActions {
  updateCanvasPadding: (padding: Pt) => void;
  updateArenaSize: (arenaSize: Pt) => void;
  scaleTo: (scale: number, smooth: boolean) => void;
  scrollTo: (scroll: Pt, smooth: boolean) => Pt | void;
  scrollBy: (scroll: Pt, smooth: boolean) => Pt | void;
  /** Optional reader for the current native scroll position. */
  getScroll?: () => Pt;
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

type DomSyncIntent =
  | { kind: "scrollBy"; delta: Pt; smooth: boolean }
  | { kind: "paddingResize"; paddingDelta: Pt }
  | { kind: "fromDomScroll" };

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
  private recentWrittenDomScrolls: Pt[] = [];
  private pendingDomScroll: Pt | undefined;
  private pendingDomSyncIntent: DomSyncIntent | undefined;
  private reconcilingClamp = false;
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
    this.debouncedFlushSpacer.cancel();
    this.pendingDomScroll = undefined;
    this.pendingDomSyncIntent = undefined;
    this.recentWrittenDomScrolls.length = 0;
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
      this.pendingDomSyncIntent = undefined;
      this.lastTransform = undefined;
      this.lastDomArenaSize = undefined;
      this.lastDomPadding = undefined;
      this.lastDomScale = undefined;
      this.lastDomSmooth = undefined;
      this.lastDomTranslate = undefined;
      this.recentWrittenDomScrolls.length = 0;
      this.pendingDomScroll = undefined;
      this.debouncedFlushSpacer.cancel();
      this.syncDomTransforming(false);
      this.spacerDirty = false;
    }
    this.currentArena = arena;
    this.syncArenaFrames();
  };
  /** Replacing the Site must not restore a departed arena from an old savepoint. */
  resetArena() {
    this.arenaLifetime = {}; this.pendingTransform = undefined; this.pendingDomSyncIntent = undefined; this.lastTransform = undefined;
    this.lastDomArenaSize = undefined; this.lastDomPadding = undefined; this.lastDomScale = undefined; this.lastDomSmooth = undefined;
    this.lastDomTranslate = undefined; this.recentWrittenDomScrolls.length = 0; this.pendingDomScroll = undefined;
    this.debouncedFlushSpacer.cancel(); this.spacerDirty = false;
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

  private recordWrittenDomScroll(scroll: Pt) {
    const queue = this.recentWrittenDomScrolls;
    const last = queue.at(-1);
    if (last && Math.abs(last.x - scroll.x) <= 0.01 && Math.abs(last.y - scroll.y) <= 0.01) {
      return;
    }
    queue.push(scroll);
    if (queue.length > MAX_RECENT_DOM_SCROLLS) {
      queue.shift();
    }
  }

  private clearWrittenDomScrolls() {
    this.recentWrittenDomScrolls.length = 0;
  }

  private isDomScrollEcho(scroll: Pt): boolean {
    const queue = this.recentWrittenDomScrolls;
    const latest = queue.at(-1);
    if (!latest) {
      return false;
    }
    const matches = (a: Pt, b: Pt) =>
      Math.abs(a.x - b.x) <= 0.5 && Math.abs(a.y - b.y) <= 0.5;
    if (matches(scroll, latest)) {
      return true;
    }
    const currentDom = this.dom.getScroll?.();
    if (currentDom && !matches(currentDom, latest)) {
      // The DOM itself moved away from the latest programmatic write, so this
      // event reflects a real user jump (e.g. clicking the scrollbar track).
      return false;
    }
    for (let i = queue.length - 2; i >= 0; i--) {
      if (matches(scroll, queue[i])) {
        return true;
      }
    }
    return false;
  }

  /** Commits any real user DOM scroll received before its rAF callback fired. */
  flushPendingDomScroll = () => {
    if (this.disposed || this.spacerDirty || !this.pendingDomScroll) {
      return;
    }
    const scroll = this.pendingDomScroll;
    this.pendingDomScroll = undefined;
    this.clearWrittenDomScrolls();
    this.commit({ scroll }, undefined, { kind: "fromDomScroll" });
  };

  /** Scroll events acknowledge the DOM position; commands never fake that event. */
  setScroll = (scroll: Pt) => {
    if (this.disposed) {
      return;
    }
    if (this.spacerDirty) {
      // Ignore stale scroll events emitted while a zoom gesture owns the layer transform.
      return;
    }
    if (this.dom.applyLayerTransform && this.isDomScrollEcho(scroll)) {
      this.pendingDomScroll = undefined;
      return;
    }
    this.pendingDomScroll = undefined;
    this.clearWrittenDomScrolls();
    this.commit({ scroll }, undefined, { kind: "fromDomScroll" });
  };
  setClipperBox = (clipperBox: Box) => {
    if (this.disposed) {
      return;
    }
    if (this.dom.applyLayerTransform) {
      const previous = this.snapshot;
      const resized = this.derive(previous, { ...previous, clipperBox });
      const paddingDelta = resized.canvasPadding.sub(previous.canvasPadding);
      if (!paddingDelta.equals(Pt.zero())) {
        if (this.spacerDirty) {
          this.commit({
            clipperBox,
            scroll: previous.scroll.plus(paddingDelta),
          });
          return;
        }
        this.flushPendingDomScroll();
        this.commit(
          {
            clipperBox,
            scroll: this.snapshot.scroll.plus(paddingDelta),
          },
          undefined,
          { kind: "paddingResize", paddingDelta },
        );
        return;
      }
    }
    this.commit({ clipperBox });
  };
  setArenaScalerSize = (arenaScalerSize: Pt) =>
    this.commit({ arenaScalerSize });

  /**
   * Synchronously repositions the decoupled canvas layer during native scroll
   * without triggering React subscribers. Returns whether the caller should
   * schedule a deferred `setScroll` commit.
   */
  syncLayerToScroll = (scroll: Pt): boolean => {
    if (!this.dom.applyLayerTransform) {
      return true;
    }
    if (this.disposed || this.spacerDirty) {
      return false;
    }
    if (this.isDomScrollEcho(scroll)) {
      return false;
    }
    this.clearWrittenDomScrolls();
    this.pendingDomScroll = scroll;
    this.syncLayerTransform({ ...this.snapshot, scroll }, false);
    return true;
  };

  private syncDomTransforming(isTransforming: boolean) {
    if (this.lastDomTransforming !== isTransforming) {
      this.lastDomTransforming = isTransforming;
      this.dom.setTransforming?.(isTransforming);
    }
  }

  private syncDomScroll(target: Pt, reconcileClamp: boolean) {
    const applied = this.dom.scrollTo(target, false);
    this.recordWrittenDomScroll(applied ?? target);
    if (reconcileClamp && applied) {
      this.reconcileDomScrollClamp(applied, target);
    }
  }

  private reconcileDomScrollClamp(applied: Pt, target: Pt) {
    const clampedX = Math.abs(applied.x - target.x) > 1;
    const clampedY = Math.abs(applied.y - target.y) > 1;
    if ((!clampedX && !clampedY) || this.reconcilingClamp) {
      return;
    }
    this.reconcilingClamp = true;
    try {
      const nextScroll = new Pt(
        clampedX ? applied.x : target.x,
        clampedY ? applied.y : target.y,
      );
      this.snapshot = this.derive(this.snapshot, {
        ...this.snapshot,
        scroll: nextScroll,
      });
      this.syncLayerTransform(this.snapshot, false);
      this.state.setState(this.snapshot, true);
    } finally {
      this.reconcilingClamp = false;
    }
  }

  flushPendingSpacer = () => {
    if (this.disposed || !this.spacerDirty || !this.dom.applyLayerTransform) {
      return;
    }
    this.debouncedFlushSpacer.cancel();
    this.spacerDirty = false;
    this.pendingDomScroll = undefined;
    const state = this.snapshot;
    this.syncSpacerDom(state);
    this.syncDomScroll(state.scroll, true);
    if (!this.reconcilingClamp) {
      this.syncLayerTransform(this.snapshot, false);
    }
  };

  private debouncedFlushSpacer = debounce(() => {
    this.flushPendingSpacer();
  }, 200);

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

  private commit(
    input: Partial<ViewportSnapshot>,
    transform?: Transform,
    domIntent?: DomSyncIntent,
  ) {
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
    if (domIntent) {
      const prevIntent = this.pendingDomSyncIntent;
      if (domIntent.kind === "fromDomScroll" && prevIntent && prevIntent.kind !== "fromDomScroll") {
        // Keep a pending programmatic intent (paddingResize / scrollBy) when a DOM scroll ack arrives in the same batch.
      } else if (domIntent.kind === "paddingResize" && prevIntent?.kind === "paddingResize") {
        this.pendingDomSyncIntent = {
          kind: "paddingResize",
          paddingDelta: prevIntent.paddingDelta.plus(domIntent.paddingDelta),
        };
      } else {
        this.pendingDomSyncIntent = domIntent;
      }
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
    const checkpoint = {
      snapshot: this.snapshot,
      arena: this.currentArena,
      lastTransform: this.lastTransform,
      pendingTransform: this.pendingTransform,
      pendingDomSyncIntent: this.pendingDomSyncIntent,
      lifetime: this.arenaLifetime,
    };
    try { return command(); }
    catch (error) {
      if (!this.disposed && checkpoint.lifetime === this.arenaLifetime) {
        this.snapshot = checkpoint.snapshot;
        this.currentArena = checkpoint.arena;
        this.lastTransform = checkpoint.lastTransform;
        this.pendingTransform = checkpoint.pendingTransform;
        this.pendingDomSyncIntent = checkpoint.pendingDomSyncIntent;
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
    } else if (this.pendingTransform || this.pendingDomSyncIntent) {
      this.updateDom(this.snapshot, previous);
    }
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
    if (this.reconcilingClamp) {
      return;
    }
    const transform = this.pendingTransform;
    const intent = this.pendingDomSyncIntent;
    this.pendingTransform = undefined;
    this.pendingDomSyncIntent = undefined;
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
          // zooming settles or the user interacts with the scrollbar.
          this.spacerDirty = true;
          this.pendingDomScroll = undefined;
          this.clearWrittenDomScrolls();
          this.debouncedFlushSpacer();
          this.syncLayerTransform(next, false);
          return;
        }
        this.spacerDirty = false;
        this.pendingDomScroll = undefined;
        this.debouncedFlushSpacer.cancel();
        this.syncSpacerDom(next, transform.arenaSize, transform.canvasPadding);
        this.syncLayerTransform(
          { ...next, scroll: transform.scroll },
          transform.smooth,
        );
        // Let the GPU CSS transition own smooth animations; snapping the
        // decoupled scroll spacer avoids native smooth-scroll events cancelling it.
        this.syncDomScroll(transform.scroll, !transform.smooth);
        return;
      }
      if (intent?.kind === "fromDomScroll") {
        if (!this.spacerDirty) {
          this.syncLayerTransform(next, false);
        }
        return;
      }
      if (intent?.kind === "scrollBy") {
        const paddingChanged =
          !previous || next.canvasPadding !== previous.canvasPadding;
        const arenaSizeChanged =
          !previous || next.arenaSize !== previous.arenaSize;
        if (intent.smooth) {
          if (this.spacerDirty) {
            this.flushPendingSpacer();
          } else if (paddingChanged || arenaSizeChanged) {
            this.syncSpacerDom(next);
          }
          this.clearWrittenDomScrolls();
          this.dom.scrollBy(intent.delta, true);
          return;
        }
        if (this.spacerDirty) {
          this.syncLayerTransform(next, false);
          return;
        }
        if (paddingChanged || arenaSizeChanged) {
          this.syncSpacerDom(next);
        }
        this.syncLayerTransform(next, false);
        this.syncDomScroll(next.scroll, true);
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
      if (paddingChanged || arenaSizeChanged) {
        this.syncSpacerDom(next);
        if (previous && intent?.kind === "paddingResize") {
          const appliedDelta =
            this.dom.scrollBy(intent.paddingDelta, false) ?? intent.paddingDelta;
          const adjustedScroll = previous.scroll.plus(appliedDelta);
          this.recordWrittenDomScroll(
            this.dom.getScroll?.() ?? adjustedScroll,
          );
          if (!appliedDelta.equals(intent.paddingDelta)) {
            this.reconcilingClamp = true;
            try {
              this.snapshot = this.derive(next, {
                ...next,
                scroll: adjustedScroll,
              });
              this.syncLayerTransform(this.snapshot, false);
              this.state.setState(this.snapshot, true);
            } finally {
              this.reconcilingClamp = false;
            }
            return;
          }
          this.syncLayerTransform(next, false);
          return;
        }
      }
      this.syncLayerTransform(next, false);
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
    const maxLimitX = clipper.x > 0 ? Math.floor(limit.x) - SCROLL_LIMIT_MARGIN_PX : limit.x;
    const maxLimitY = clipper.y > 0 ? Math.floor(limit.y) - SCROLL_LIMIT_MARGIN_PX : limit.y;
    return new Pt(
      target.x < 0
        ? Math.max(chunkX, -target.x)
        : target.x > maxLimitX
          ? Math.max(chunkX, target.x - maxLimitX)
          : 0,
      target.y < 0
        ? Math.max(chunkY, -target.y)
        : target.y > maxLimitY
          ? Math.max(chunkY, target.y - maxLimitY)
          : 0,
    );
  }

  private transform(scale: number, scroll: Pt, smooth: boolean) {
    if (this.disposed) {
      return;
    }
    this.flushPendingDomScroll();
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
    const next = this.derive(previous, {
      ...scaled,
      ...(this.dom.applyLayerTransform ? { scroll: nextScroll } : undefined),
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
    this.flushPendingDomScroll();
    this.debouncedUnsetIsTransforming();
    const state = this.snapshot;
    const targetScroll = state.scroll.plus(delta);
    const growth = this.scrollSpaceGrowth(targetScroll, state);
    if (this.dom.applyLayerTransform) {
      const smooth = opts?.smooth ?? false;
      this.commit(
        {
          isTransforming: true,
          ...(smooth ? undefined : { scroll: targetScroll.plus(growth) }),
          extraPadding: state.extraPadding.plus(growth),
        },
        undefined,
        { kind: "scrollBy", delta, smooth },
      );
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
