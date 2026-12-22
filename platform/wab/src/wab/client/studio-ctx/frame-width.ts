import type { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import type { ModelFieldStore } from "@/wab/client/studio-ctx/model-snapshots";
import { ensureAutoDerivedFrameWidth, getAutoDerivedFrameWidthStore } from "@/wab/shared/Arenas";
import type { ArenaFrame } from "@/wab/shared/model/classes";
import { arrayEq, assert } from "@/wab/shared/common";
import { useMemo, useState } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";

// A known frame keeps its captured primitive source across final renders and
// remounts. New demands must belong to this Studio's current model lifetime.
const frameWidths = new WeakMap<StudioCtx, WeakMap<ArenaFrame, ModelFieldStore<number>>>();
function frameWidthSource(studio: StudioCtx, frame: ArenaFrame): ModelFieldStore<number> {
  let frames = frameWidths.get(studio);
  const cached = frames?.get(frame);
  if (cached) { return cached; }
  const arena = studio.arenaState, lifetime = arena.lifetime();
  assert(!lifetime.aborted && arena.isCurrentLifetime(lifetime), "Cannot demand frame width from a departed arena lifetime");
  const models = studio.modelSnapshots;
  const member = arena.frameMembershipStore.getState().find((ref) => ref.uid === frame.uid);
  assert(member && models.resolve(member) === frame, "Cannot attach a foreign frame to the current width source");
  const widthField = models.field(frame, "width");
  const modeField = models.field(frame, "widthMode");
  const autoStore = getAutoDerivedFrameWidthStore(frame);
  const read = () => {
    const authoredWidth = widthField.getState();
    return modeField.getState() === "hug"
      ? ensureAutoDerivedFrameWidth(frame, authoredWidth)
      : authoredWidth;
  };
  const source: ModelFieldStore<number> = {
    getState: read,
    getInitialState: read,
    subscribe: (listener) => {
      if (lifetime.aborted || !arena.isCurrentLifetime(lifetime)) { return () => undefined; }
      let previous = read();
      const notify = () => {
        const next = read();
        if (!Object.is(next, previous)) {
          const before = previous;
          previous = next;
          listener(next, before);
        }
      };
      const offWidth = widthField.subscribe(notify);
      const offMode = modeField.subscribe(notify);
      const offAuto = autoStore.subscribe(notify);
      let closed = false;
      const stop = () => {
        if (closed) { return; }
        closed = true;
        offWidth();
        offMode();
        offAuto();
        lifetime.removeEventListener("abort", stop);
      };
      lifetime.addEventListener("abort", stop, { once: true });
      return stop;
    },
  };
  if (!frames) { frames = new WeakMap(); frameWidths.set(studio, frames); }
  frames.set(frame, source);
  return source;
}

// No frame was requested; no authored width or model field is read.
const noFrameWidth: ModelFieldStore<number> = {
  getState: () => 0,
  getInitialState: () => 0,
  subscribe: () => () => undefined,
};

export function useFrameWidth(studio: StudioCtx, frame: ArenaFrame | undefined): number {
  const source = useMemo(() => frame ? frameWidthSource(studio, frame) : noFrameWidth, [studio, frame]);
  return useStore(source);
}

export function useFrameWidths(studio: StudioCtx, frames: readonly ArenaFrame[]) {
  const [stableFrames, setStableFrames] = useState(() => frames.slice());
  if (!arrayEq(stableFrames, frames)) { setStableFrames(frames.slice()); }
  const source = useMemo<ModelFieldStore<readonly number[]>>(
    () => createFrameWidthsSource(stableFrames, studio),
    [studio, stableFrames],
  );
  return useStore(source, useShallow((widths) => widths));
}

function createFrameWidthsSource(
  stableFrames: readonly ArenaFrame[],
  studio: StudioCtx,
): ModelFieldStore<readonly number[]> {
  const sources = stableFrames.map((frame) => frameWidthSource(studio, frame));
  const initial = Object.freeze(sources.map((item) => item.getInitialState()));
  let current = Object.freeze(sources.map((item) => item.getState()));
  const read = () => {
    const next = sources.map((item) => item.getState());
    if (!arrayEq(current, next)) { current = Object.freeze(next); }
    return current;
  };
  return {
    getState: read,
    getInitialState: () => initial,
    subscribe: (listener) => {
      let previous = read();
      const notify = () => {
        const next = read();
        if (next !== previous) { const before = previous; previous = next; listener(next, before); }
      };
      const stops = sources.map((item) => item.subscribe(notify));
      return () => stops.forEach((stop) => stop());
    },
  };
}
