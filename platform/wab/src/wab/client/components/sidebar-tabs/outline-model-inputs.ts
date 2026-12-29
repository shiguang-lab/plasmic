import type { CanvasObserverInput } from "@/wab/client/components/canvas/canvas-observer";
import type { ViewCtx } from "@/wab/client/studio-ctx/view-ctx";
import { arrayEq, ensure } from "@/wab/shared/common";
import { flattenTpls } from "@/wab/shared/core/tpls";
import { flattenVals, isValComponent } from "@/wab/shared/core/val-nodes";
import { isKnownRenderExpr, isKnownTplComponent, isKnownTplSlot, isKnownTplTag, TplNode } from "@/wab/shared/model/classes";
import * as React from "react";

const empty: readonly unknown[] = Object.freeze([]);
export interface OutlineExpansionState {
  expandAll: boolean;
  isExpanded(key: string): boolean;
}
interface OutlineObserverInput extends CanvasObserverInput {
  getState(): readonly unknown[];
  getTreeState(): readonly unknown[];
  bindExpansion?(
    read: () => OutlineExpansionState,
    subscribe: (onChange: () => void) => () => void,
  ): () => void;
}
const inactive: OutlineObserverInput = { getState: () => empty, getTreeState: () => empty, subscribe: () => () => undefined };

/** The outline reads the actual artboard model capsules, registrations and
 * committed Val environments/props. No model read tracking or global revision. */
export class OutlineModelInputs implements OutlineObserverInput {
  private readonly models;
  private current: readonly unknown[] = empty;
  private treeCurrent: readonly unknown[] = empty;
  private inputs: Set<CanvasObserverInput> | undefined;
  private rebindInputs = new Set<CanvasObserverInput>();
  private inputValues = new Map<CanvasObserverInput, unknown>();
  private lastTreeSnapshot = new Map<CanvasObserverInput, unknown>();
  private lastTreeContext: readonly unknown[] = empty;
  private context: readonly unknown[] = empty;
  private readonly listeners = new Set<() => void>();
  private readonly stops = new Map<CanvasObserverInput, () => void>();
  private observedNodes = new WeakMap<TplNode, Set<TplNode>>();
  private expansionBindings = new Map<() => OutlineExpansionState, () => void>();
  private connected = false;
  private retired = false;
  private captureVersion = 0;
  constructor(private readonly view: ViewCtx) { this.models = view.studioCtx.modelSnapshots; }
  bindExpansion(
    read: () => OutlineExpansionState,
    subscribe: (onChange: () => void) => () => void,
  ): () => void {
    const unbind = () => {
      const stop = this.expansionBindings.get(read);
      if (stop) {
        this.expansionBindings.delete(read);
        stop();
      }
    };
    if (this.closed()) {
      return () => undefined;
    }
    if (this.expansionBindings.has(read)) {
      return unbind;
    }
    const stop = subscribe(() => {
      if (this.closed()) {
        this.disconnect();
        return;
      }
      this.attachExpandedSources();
    });
    this.expansionBindings.set(read, stop);
    if (this.connected) {
      this.attachExpandedSources();
    }
    return unbind;
  }
  private readMergedExpansion(): OutlineExpansionState | undefined {
    if (this.expansionBindings.size === 0) {
      return undefined;
    }
    const states = [...this.expansionBindings.keys()].map((read) => read());
    if (states.length === 1) {
      return states[0];
    }
    if (states.some((state) => state.expandAll)) {
      return { expandAll: true, isExpanded: () => true };
    }
    return {
      expandAll: false,
      isExpanded: (key) => states.some((state) => state.isExpanded(key)),
    };
  }
  private closed = () => {
    if (this.retired || this.view.disposeSignal.aborted || this.view.isDisposed || this.models !== this.view.studioCtx.modelSnapshots || this.view.canvasRenderOwner.isDisposed) { this.retired = true; return true; }
    return false;
  };
  private collectTplNodes(root: TplNode): TplNode[] {
    const expansion = this.readMergedExpansion();
    let observed = this.observedNodes.get(root);
    if (!observed) {
      observed = new Set();
      this.observedNodes.set(root, observed);
    }
    const currentObserved = observed;
    if (!expansion || expansion.expandAll) {
      return flattenTpls(root);
    }
    const result: TplNode[] = [];
    const seen = new Set<TplNode>();
    const nextObserved = new Set<TplNode>();
    const queue: TplNode[] = [root];
    const pushChildren = (node: TplNode, onlyObserved: boolean) => {
      const add = (child: TplNode) => {
        if (!onlyObserved || currentObserved.has(child)) {
          queue.push(child);
        }
      };
      if (isKnownTplTag(node)) {
        for (const child of node.children) {
          add(child);
        }
      } else if (isKnownTplSlot(node)) {
        for (const child of node.defaultContents) {
          add(child);
        }
      } else if (isKnownTplComponent(node)) {
        for (const vs of node.vsettings) {
          for (const arg of vs.args) {
            if (isKnownRenderExpr(arg.expr)) {
              for (const child of arg.expr.tpl) {
                add(child);
              }
            }
          }
        }
      }
    };
    for (let i = 0; i < queue.length; i++) {
      const node = queue[i];
      if (!node || seen.has(node)) {
        continue;
      }
      seen.add(node);
      nextObserved.add(node);
      result.push(node);
      const isExpanded =
        node === root || expansion.isExpanded(String(node.uid));
      pushChildren(node, !isExpanded);
    }
    this.observedNodes.set(root, nextObserved);
    return result;
  }
  private attachExpandedSources() {
    if (!this.inputs || this.closed()) {
      return;
    }
    const version = ++this.captureVersion;
    const prevSize = this.inputs.size;
    const sources = this.sources();
    if (sources.size === prevSize) {
      let allKnown = true;
      for (const source of sources) {
        if (!this.inputs.has(source)) {
          allKnown = false;
          break;
        }
      }
      if (allKnown) {
        return;
      }
    }
    this.inputs = sources;
    for (const [source, stop] of this.stops) {
      if (!sources.has(source)) {
        this.stops.delete(source);
        this.inputValues.delete(source);
        this.lastTreeSnapshot.delete(source);
        stop();
        if (version !== this.captureVersion) {
          return;
        }
      }
    }
    for (const source of this.lastTreeSnapshot.keys()) {
      if (!sources.has(source)) {
        this.lastTreeSnapshot.delete(source);
      }
    }
    for (const source of sources) {
      if (!this.inputValues.has(source)) {
        const value = source.getState();
        this.inputValues.set(source, value);
        // Seed newly expanded lazy sources without churning treeCurrent, so
        // neither expand nor the next focus-only notification triggers a rebuild.
        if (source !== this.view.selectionStore && source !== this.view.studioCtx.selectionStore) {
          this.lastTreeSnapshot.set(source, value);
        }
      }
      if (this.connected && !this.stops.has(source)) {
        const pending = () => undefined;
        this.stops.set(source, pending);
        const stop = source.subscribe(() => this.changed(source));
        if (this.connected && this.stops.get(source) === pending && !this.closed()) {
          this.stops.set(source, stop);
        } else {
          if (this.stops.get(source) === pending) {
            this.stops.delete(source);
          }
          stop();
        }
        if (this.closed()) {
          this.disconnect();
          this.current = this.treeCurrent = empty;
          return;
        }
        if (version !== this.captureVersion) {
          return;
        }
      }
    }
  }
  private sources() {
    const { view } = this;
    const sources = new Set<CanvasObserverInput>([view.frameState.valRootStore, view.studioCtx.selectionStore, view.selectionStore, view.variantStore, view.canvasRenderOwner.dataTokenInputs(view).store]);
    // Render capsules can replace children/slot arguments, and committed Val
    // contents can introduce new runtime inputs. Lock and focus notifications
    // reuse the existing input set.
    this.rebindInputs = new Set([view.frameState.valRootStore]);
    const components = new Set([view.component, ...view.componentStackFrames().map((frame) => frame.tplComponent.component)]);
    for (const component of components) {
      const componentInput = view.canvasRenderOwner.observerInput(view, component);
      const contractInput = view.canvasRenderOwner.componentContractInput(view, component);
      sources.add(componentInput);
      sources.add(contractInput);
      this.rebindInputs.add(contractInput);
      for (const node of this.collectTplNodes(component.tplTree)) {
        const nodeInput = view.canvasRenderOwner.observerInput(view, node);
        sources.add(nodeInput);
        sources.add(this.models.declaredField(node, "locked"));
        if (isKnownTplTag(node)) {
          const childrenField = this.models.declaredField(node, "children");
          sources.add(childrenField); this.rebindInputs.add(childrenField);
        } else if (isKnownTplSlot(node)) {
          const defaultField = this.models.declaredField(node, "defaultContents");
          sources.add(defaultField); this.rebindInputs.add(defaultField);
        } else if (isKnownTplComponent(node)) {
          const componentField = this.models.declaredField(node, "component");
          sources.add(componentField); this.rebindInputs.add(componentField);
          const vsettingsField = this.models.declaredField(node, "vsettings");
          sources.add(vsettingsField); this.rebindInputs.add(vsettingsField);
          for (const vs of node.vsettings) {
            const argsField = this.models.declaredField(vs, "args");
            sources.add(argsField); this.rebindInputs.add(argsField);
            for (const arg of vs.args) {
              const exprField = this.models.declaredField(arg, "expr");
              sources.add(exprField); this.rebindInputs.add(exprField);
              if (isKnownRenderExpr(arg.expr)) {
                const tplField = this.models.declaredField(arg.expr, "tpl");
                sources.add(tplField); this.rebindInputs.add(tplField);
              }
            }
          }
          sources.add(view.canvasCtx.registrations.component(node.component.name));
        }
      }
    }
    const root = view.frameState.valRootStore.getState();
    if (root) {
      flattenVals(root).forEach((value) => {
        sources.add(value.runtimeInputs);
        if (isValComponent(value)) { sources.add(value.componentRuntimeInputs); this.rebindInputs.add(value.componentRuntimeInputs); }
      });
    }
    return sources;
  }
  private capture = () => {
    const version = ++this.captureVersion;
    if (this.closed()) { this.disconnect(); this.current = this.treeCurrent = empty; return this.current; }
    const { view } = this;
    const context = [view.selectionStore.getState().context, view.variantStore.getState().frames];
    const rebind = !this.inputs || !arrayEq(this.context, context) ||
      [...this.rebindInputs].some((source) => !Object.is(this.inputValues.get(source), source.getState()));
    const sources = rebind ? this.sources() : ensure(this.inputs, "Outline inputs must be collected before reuse");
    this.inputs = sources;
    this.context = context;
    const selectionState = view.selectionStore.getState();
    const values: unknown[] = [selectionState.context, selectionState.cloneKeys[0]];
    // Repeated instances resolve conditions/hidden slots against the selected
    // clone's environment. Ordinary focus/hover changes keep both current and
    // treeCurrent cached so scrolling/hovering never rescans the artboard.
    const treeContext: readonly unknown[] = [context[0], selectionState.cloneKeys[0]];
    const treeValues: unknown[] = [...treeContext];
    const nextTreeSnapshot = new Map<CanvasObserverInput, unknown>();
    let treeChanged =
      this.treeCurrent === empty ||
      !arrayEq(this.lastTreeContext, treeContext);
    this.inputValues = new Map();
    for (const source of sources) {
      const value = source.getState();
      this.inputValues.set(source, value);
      if (source !== view.selectionStore && source !== view.studioCtx.selectionStore) {
        values.push(value);
        treeValues.push(value);
        nextTreeSnapshot.set(source, value);
        if (
          !this.lastTreeSnapshot.has(source) ||
          !Object.is(this.lastTreeSnapshot.get(source), value)
        ) {
          treeChanged = true;
        }
      }
    }
    if (!treeChanged && nextTreeSnapshot.size !== this.lastTreeSnapshot.size) {
      treeChanged = true;
    }
    if (!arrayEq(this.current, values)) { this.current = Object.freeze(values); }
    if (treeChanged) {
      this.lastTreeContext = Object.freeze(treeContext);
      this.lastTreeSnapshot = nextTreeSnapshot;
      this.treeCurrent = Object.freeze(treeValues);
    }
    if (this.connected) {
      for (const source of sources) {
        if (!this.stops.has(source)) {
          // Native sources can publish catch-up synchronously while connecting.
          // Reserve this lease before that callback re-enters capture().
          const pending = () => undefined;
          this.stops.set(source, pending);
          const stop = source.subscribe(() => this.changed(source));
          if (this.connected && this.stops.get(source) === pending && !this.closed()) { this.stops.set(source, stop); }
          else { if (this.stops.get(source) === pending) { this.stops.delete(source); } stop(); }
        }
        // A nested capture owns the latest source set; never reconcile against
        // the outer, superseded topology after its subscription has returned.
        if (this.closed()) { this.disconnect(); this.current = this.treeCurrent = empty; return this.current; }
        if (version !== this.captureVersion) { return this.current; }
      }
      for (const [source, stop] of this.stops) {
        if (!sources.has(source)) { this.stops.delete(source); stop(); }
        if (version !== this.captureVersion) { return this.current; }
      }
    }
    return this.current;
  };
  getState = () => {
    if (this.closed() || !this.connected || this.current === empty) { return this.capture(); }
    return this.current;
  };
  getTreeState = () => { this.getState(); return this.treeCurrent; };
  private disconnect = () => {
    this.captureVersion++;
    this.connected = false;
    if (this.closed()) {
      this.expansionBindings.forEach((stop) => stop());
      this.expansionBindings.clear();
    }
    this.view.disposeSignal.removeEventListener("abort", this.changed);
    this.view.canvasRenderOwner.lifetime.removeEventListener("abort", this.changed);
    this.stops.forEach((stop) => stop()); this.stops.clear();
  };
  private changed = (source?: CanvasObserverInput | Event) => {
    // Native transactions install their final snapshots before publication.
    // The first callback captures all of them; subsequent field notifications
    // must not rescan/rebind the same artboard once per changed field.
    if (!this.closed() && source && "getState" in source) {
      if (
        source === this.view.selectionStore ||
        source === this.view.studioCtx.selectionStore
      ) {
        const sel = this.view.selectionStore.getState();
        const nextTreeContext: readonly unknown[] = [sel.context, sel.cloneKeys[0]];
        if (arrayEq(this.lastTreeContext, nextTreeContext)) {
          return;
        }
      } else if (
        !this.inputValues.has(source) ||
        Object.is(this.inputValues.get(source), source.getState())
      ) {
        return;
      }
    }
    const previous = this.current;
    this.capture();
    if (previous !== this.current) { this.listeners.forEach((listener) => listener()); }
  };
  subscribe = (listener: () => void) => {
    if (this.closed()) { return () => undefined; }
    this.listeners.add(listener);
    if (!this.connected) { this.connected = true; this.view.disposeSignal.addEventListener("abort", this.changed, { once: true }); this.view.canvasRenderOwner.lifetime.addEventListener("abort", this.changed, { once: true }); this.capture(); }
    return () => { this.listeners.delete(listener); if (!this.listeners.size) { this.disconnect(); } };
  };
}
const owners = new WeakMap<ViewCtx, OutlineModelInputs>();
export function getOutlineModelInput(view: ViewCtx | undefined): OutlineObserverInput {
  if (!view) { return inactive; }
  let source = owners.get(view);
  if (!source) { source = new OutlineModelInputs(view); owners.set(view, source); }
  return source;
}
export function useOutlineModelSnapshot(view: ViewCtx) {
  const source = getOutlineModelInput(view);
  return React.useSyncExternalStore(source.subscribe, source.getState, source.getState);
}
