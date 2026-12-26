import type { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import type { ModelFieldStore } from "@/wab/client/studio-ctx/model-snapshots";
import {
  ensureAutoDerivedFrameWidth,
  getAutoDerivedFrameWidthStore,
  getFrameSizeOwner,
} from "@/wab/shared/Arenas";
import type { ArenaFrame, ObjInst } from "@/wab/shared/model/classes";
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

  const capture = (used?: Set<ModelFieldStore<unknown>>) => {
    const read = <T extends ObjInst, Key extends Exclude<keyof T, "uid"> & string>(model: T, key: Key) => {
      const store = models.field(model, key);
      used?.add(store);
      return store.getState();
    };
    let owner: ArenaFrame = frame;
    let seen: Set<ArenaFrame> | undefined;
    while (true) {
      const sourceRef = read(owner, "sourceFrame");
      if (!sourceRef) { break; }
      const next = models.resolve(sourceRef);
      if (!seen) { seen = new Set([owner]); }
      if (seen.has(next)) { break; }
      seen.add(next);
      owner = next;
    }
    const authoredWidth = read(owner, "width");
    const widthMode = read(owner, "widthMode");
    return widthMode === "hug"
      ? ensureAutoDerivedFrameWidth(frame, authoredWidth)
      : authoredWidth;
  };

  let current = capture();
  const initial = current;

  const isActive = () =>
    !lifetime.aborted &&
    arena.isCurrentLifetime(lifetime) &&
    models === studio.modelSnapshots;

  const source: ModelFieldStore<number> = {
    getState: () => current,
    getInitialState: () => initial,
    subscribe: (listener) => {
      if (!isActive()) { return () => undefined; }
      const fields = new Map<ModelFieldStore<unknown>, () => void>();
      let autoOwner: ArenaFrame | undefined;
      let offAuto: () => void = () => undefined;
      let closed = false;

      const syncBindings = (nextFields: ReadonlySet<ModelFieldStore<unknown>>) => {
        for (const [store, off] of fields) {
          if (!nextFields.has(store)) { off(); fields.delete(store); }
        }
        for (const store of nextFields) {
          if (!fields.has(store)) {
            fields.set(store, store.subscribe(notify));
          }
        }
        const nextOwner = getFrameSizeOwner(frame);
        if (nextOwner !== autoOwner) {
          offAuto();
          autoOwner = nextOwner;
          offAuto = getAutoDerivedFrameWidthStore(frame).subscribe(notify);
        }
      };

      const notify = () => {
        if (closed || !isActive()) { stop(); return; }
        const nextFields = new Set<ModelFieldStore<unknown>>();
        const next = capture(nextFields);
        syncBindings(nextFields);
        if (!Object.is(next, current)) {
          const before = current;
          current = next;
          listener(next, before);
        }
      };

      const initialFields = new Set<ModelFieldStore<unknown>>();
      current = capture(initialFields);
      syncBindings(initialFields);

      const stop = () => {
        if (closed) { return; }
        closed = true;
        fields.forEach((off) => off());
        fields.clear();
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
