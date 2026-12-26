import { canvasFactory } from "@/wab/client/components/canvas/canvas-factories";
import type { SubDeps } from "@/wab/client/components/canvas/subdeps";
import type { ViewCtx } from "@/wab/client/studio-ctx/view-ctx";
import type React from "react";

export interface CanvasObserverInput {
  getState(): unknown;
  subscribe(listener: () => void): () => void;
}

/** Share a single native abort listener per AbortSignal across all canvas
 * observers so mounting thousands of nodes avoids O(N) EventTarget churn. */
const abortHubs = new WeakMap<
  AbortSignal,
  { listeners: Set<() => void>; onAbort: () => void }
>();

function subscribeAbort(signal: AbortSignal, listener: () => void): () => void {
  if (signal.aborted) {
    listener();
    return () => undefined;
  }
  let hub = abortHubs.get(signal);
  if (!hub) {
    const listeners = new Set<() => void>();
    const onAbort = () => {
      abortHubs.delete(signal);
      const pending = [...listeners];
      listeners.clear();
      for (const cb of pending) {
        cb();
      }
    };
    hub = { listeners, onAbort };
    abortHubs.set(signal, hub);
    signal.addEventListener("abort", onAbort, { once: true });
  }
  hub.listeners.add(listener);
  return () => {
    const current = abortHubs.get(signal);
    if (!current) { return; }
    current.listeners.delete(listener);
    if (!current.listeners.size) {
      abortHubs.delete(signal);
      signal.removeEventListener("abort", current.onAbort);
    }
  };
}

/** The projection holds a real ReactNode and the inputs/resources that produced
 * it. It can be evaluated during an external-store consistency check, so its
 * renderer must only return component elements and never call Hooks. */
export class CanvasObservedRenderSource {
  private current?: { node: React.ReactNode; pass: ReturnType<ViewCtx["canvasRenderOwner"]["beginRender"]>; input: unknown };
  private dirty = true;
  private state: "pending" | "active" | "disposed";
  private stopInput?: () => void;
  private stopViewAbort?: () => void;
  private stopOwnerAbort?: () => void;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly view: ViewCtx, private readonly render: (onRenderInvalidated: () => void) => React.ReactNode, private readonly input?: CanvasObserverInput, private readonly onUpdate?: () => void, lazy = false) {
    this.state = lazy ? "pending" : "disposed";
    if (!lazy) {
      this.resume();
    }
  }
  get isDisposed() { return this.state === "disposed"; }
  private viewClosed() {
    return this.view.isDisposed || this.view.disposeSignal.aborted || this.view.canvasRenderOwner.isDisposed;
  }
  private resume() {
    if (this.state === "active" || this.viewClosed()) { return; }
    this.state = "active";
    this.dirty = true;
    this.view.trackCanvasObserver(this);
    this.stopViewAbort = subscribeAbort(this.view.disposeSignal, this.retire);
    if (this.state === "active") {
      this.stopOwnerAbort = subscribeAbort(this.view.canvasRenderOwner.lifetime, this.retire);
    }
  }
  private retire = () => {
    const listeners = [...this.listeners];
    this.dispose();
    listeners.forEach((listener) => listener());
  };
  private publish = () => { if (this.state === "active" && this.dirty) { this.listeners.forEach((listener) => listener()); } };
  private invalidate = () => {
    if (this.state !== "active") { return; }
    this.dirty = true;
    if (this.onUpdate) { this.onUpdate(); }
    else { this.view.addRerenderObserver(this.publish); }
  };
  getState = () => {
    if (this.state === "pending") {
      this.resume();
    }
    if (this.state !== "active" || this.viewClosed()) { return null; }
    const input = this.input?.getState();
    if (!this.current || this.dirty || this.current.input !== input) {
      const owner = this.view.canvasRenderOwner;
      const pass = owner.beginRender(this.invalidate);
      try {
        this.current = { pass, input, node: this.render(this.invalidate) };
        this.dirty = false;
      } finally { owner.endRender(pass); }
    }
    return this.current.node;
  };
  getInitialState = this.getState;
  subscribe = (listener: () => void) => {
    this.resume();
    if (this.state !== "active") { return () => undefined; }
    this.listeners.add(listener);
    this.stopInput ??= this.input?.subscribe(this.invalidate);
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) { this.stopInput?.(); this.stopInput = undefined; }
    };
  };
  commit() {
    this.resume();
    void this.getState();
    if (this.state === "active" && this.current) {
      this.view.commitCanvasObserver(this);
      this.view.canvasRenderOwner.commitRender(this.current.pass);
    }
  }
  dispose() {
    if (this.state !== "active") {
      this.state = "disposed";
      return;
    }
    this.state = "disposed";
    this.stopInput?.(); this.stopInput = undefined;
    this.listeners.clear();
    this.stopViewAbort?.(); this.stopViewAbort = undefined;
    this.stopOwnerAbort?.(); this.stopOwnerAbort = undefined;
    this.view.canvasRenderOwner.releaseRenderListener(this.invalidate);
    this.view.disposeCanvasObserver(this);
  }
}

export const mkUseCanvasObserver = canvasFactory((sub: SubDeps, view: ViewCtx, input?: CanvasObserverInput) =>
  function renderWithCanvasInputs(render: (onRenderInvalidated: () => void) => React.ReactNode, _name = "canvas", onUpdate?: () => void, key?: React.Key) {
    return sub.React.createElement(sub.CanvasObserver, {
      ...(key !== undefined ? { key } : {}),
      source: new CanvasObservedRenderSource(view, render, input, onUpdate),
    });
  },
);
