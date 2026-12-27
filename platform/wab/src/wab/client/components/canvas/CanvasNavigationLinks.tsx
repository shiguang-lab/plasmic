import $ from "jquery";
import styles from "@/wab/client/components/canvas/CanvasNavigationLinks.module.less";
import { CanvasViewFieldRecipe, useCanvasViewValue } from "@/wab/client/components/canvas/canvas-view-inputs";
import { computeElementVisibility } from "@/wab/client/components/canvas/HoverBox/visible-bounds";
import { GeometrySnapshot } from "@/wab/client/components/canvas/geometry-snapshot";
import { routeNavigation, NavigationRoute } from "@/wab/client/components/canvas/navigation-routing";
import { useCurrentModelWorld } from "@/wab/client/components/variants/variant-model-world";
import { useCanvasRenderCount } from "@/wab/client/hooks/useCanvasRenderStatus";
import { useI18n } from "@/wab/client/i18n";
import { useStudioArena, useViewRegistry, useViewReady } from "@/wab/client/studio-ctx/arena-state";
import { useActiveContentEditor } from "@/wab/client/studio-ctx/canvas-content-editor";
import { useStudioOverlayState } from "@/wab/client/studio-ctx/studio-overlay-state";
import { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import { ViewRegistryEntry } from "@/wab/client/studio-ctx/studio-view-registry";
import { ViewCtx } from "@/wab/client/studio-ctx/view-ctx";
import { useViewVariants } from "@/wab/client/studio-ctx/variant-state";
import { useCanvasZoom, subscribeViewport } from "@/wab/client/studio-ctx/viewport-state";
import { getFrameHeight, getFrameWidth } from "@/wab/shared/Arenas";
import { isCodeComponent, isPageComponent } from "@/wab/shared/core/components";
import { collectPageNavigations, PageNavigation } from "@/wab/shared/core/page-navigation";
import { Box, Rect } from "@/wab/shared/geom";
import { Arena, ArenaFrame, isKnownArena, isKnownTplComponent } from "@/wab/shared/model/classes";
import {
  CanvasFlowConnector,
  deleteArenaConnector,
  readArenaConnectors,
  updateArenaConnector,
} from "@/wab/shared/copilot/canvas-flow";
import { flattenTpls } from "@/wab/shared/core/tpls";
import { CheckOutlined, DeleteOutlined, EditOutlined } from "@ant-design/icons";
import { Button, Input } from "antd";
import { ok } from "neverthrow";
import * as React from "react";
import ResizeObserver from "resize-observer-polyfill";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";

interface FrameTarget { frame: ArenaFrame; view?: ViewCtx; }
interface MeasuredLink { link: PageNavigation; source: Rect; target?: FrameTarget; targetRect?: Rect; route?: NavigationRoute; }

/** Use live DOM geometry: frame drag transforms need not have reached the model yet. */
function frameBounds(studio: StudioCtx, target: FrameTarget, snapshot?: GeometrySnapshot): Rect {
  const element = target.view?.canvasCtx.$viewport()[0];
  if (element?.isConnected && studio.viewportCtx) {
    const box = snapshot ? snapshot.getRect(element) : element.getBoundingClientRect();
    if (box.width > 0 && box.height > 0) {
      return studio.viewportCtx.clientToScaler(Box.fromRect(box)).rect();
    }
  }
  return { left: target.frame.left ?? 0, top: target.frame.top ?? 0, width: getFrameWidth(target.frame), height: getFrameHeight(target.frame) };
}

function frameHeaderBounds(studio: StudioCtx, target: FrameTarget, snapshot?: GeometrySnapshot): Rect[] {
  const header = target.view?.canvasCtx.$viewport()[0]?.parentElement?.querySelector(".CanvasFrame__Label");
  if (!header || !studio.viewportCtx) { return []; }
  const bounds = snapshot ? snapshot.getRect(header) : header.getBoundingClientRect();
  return bounds.width > 0 && bounds.height > 0 ? [studio.viewportCtx.clientToScaler(Box.fromRect(bounds)).rect()] : [];
}

function measureElement(element: HTMLElement, snapshot?: GeometrySnapshot): Box | undefined {
  if (!element.isConnected) { return undefined; }
  const bounds = Box.mergeBBs([snapshot ? snapshot.getRect(element) : element.getBoundingClientRect()]);
  return bounds ? computeElementVisibility($(element), bounds, snapshot).visible : undefined;
}

function measureSource(view: ViewCtx, link: PageNavigation, frame: Rect, snapshot?: GeometrySnapshot): Rect | undefined {
  const [val, doms] = view.maybeDomsForTpl(link.tpl, { ignoreFocusedCloneKey: true });
  let elements = (doms ?? []).filter((element) => element.isConnected);
  let matchedPart = false;
  // Registered component parts can locate an action inside a compound widget.
  if (isKnownTplComponent(link.tpl) && isCodeComponent(link.tpl.component)) {
    const parts = view.getCodeComponentMeta(link.tpl.component)?.canvasParts;
    const part = Object.values(parts ?? {}).find((candidate) => candidate.props.includes(link.prop));
    if (part) {
      const matches = elements.flatMap((element) => Array.from(element.querySelectorAll<HTMLElement>(part.selector))).filter((element) => element.isConnected);
      if (matches.length) { elements = matches; matchedPart = true; }
    }
  }
  if (!elements.length) { return undefined; }
  // Repeated templates and compound part matches render multiple instances for one tpl;
  // anchor on the first visible instance instead of averaging across rows/cards.
  const repeated = matchedPart || (val?.fibers.length ?? 0) > 1 || !val || elements.some((element) => element.parentElement !== elements[0].parentElement);
  let visible: Box | undefined;
  if (repeated && elements.length > 1) {
    for (const element of elements) {
      visible = measureElement(element, snapshot);
      if (visible) { break; }
    }
  } else {
    const bounds = Box.mergeBBs(elements.map((element) => snapshot ? snapshot.getRect(element) : element.getBoundingClientRect()));
    visible = bounds ? computeElementVisibility($(elements), bounds, snapshot).visible : undefined;
  }
  if (!visible) { return undefined; }
  return { left: frame.left + visible.left(), top: frame.top + visible.top(), width: visible.width(), height: visible.height() };
}

export const CanvasNavigationLinks = React.memo(function CanvasNavigationLinks({ studioCtx }: { studioCtx: StudioCtx }) {
  const world = useCurrentModelWorld(studioCtx);
  const currentArena = useStudioArena(studioCtx, (state) => state.current);
  const kind = useStudioArena(studioCtx, (state) => state.kind);
  const hidden = useStudioOverlayState(studioCtx, (state) => state.screenshotting);
  const contentEditor = useActiveContentEditor(studioCtx);
  if (kind !== "mixed" || hidden || contentEditor || !currentArena || !world.isCurrent()) {
    return null;
  }
  return (
    <MixedCanvasNavigationLinks
      studioCtx={studioCtx}
      currentArena={currentArena}
      world={world}
    />
  );
});

const MixedCanvasNavigationLinks = React.memo(function MixedCanvasNavigationLinks({
  studioCtx,
  currentArena,
  world,
}: {
  studioCtx: StudioCtx;
  currentArena: NonNullable<ReturnType<typeof useStudioArena<import("@/wab/client/studio-ctx/model-snapshots").ModelRef<import("@/wab/shared/Arenas").AnyArena> | null>>>;
  world: ReturnType<typeof useCurrentModelWorld>;
}) {
  const resolvedArena = world.models.resolve(currentArena);
  const refs = useStudioArena(studioCtx, (state) => state.frames);
  const entries = useViewRegistry(
    studioCtx,
    useShallow((state) => state.filter((entry) => refs.includes(entry.frame))),
  );
  const [selected, setSelected] = React.useState<string>();
  const frames = React.useMemo(() => refs.map((ref) => ({ frame: world.models.resolve(ref), view: entries.find((entry) => entry.frame === ref)?.view })), [refs, entries, world]);
  React.useEffect(() => {
    if (selected && !selected.startsWith("connector:") && !frames.some(({ frame }) => selected.startsWith(`${frame.uuid}:`))) { setSelected(undefined); }
  }, [frames, selected]);
  React.useEffect(() => {
    if (!selected) { return; }
    const dismiss = (event: Event) => {
      if (!(event.target instanceof Element) || !event.target.closest('[data-test-id="canvas-navigation-links"]')) { setSelected(undefined); }
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setSelected(undefined); } };
    const docs = [document, ...frames.flatMap(({ view }) => view ? [view.canvasCtx.$doc()[0]] : [])];
    docs.forEach((doc) => { doc.addEventListener("pointerdown", dismiss); doc.addEventListener("keydown", escape); });
    return () => docs.forEach((doc) => { doc.removeEventListener("pointerdown", dismiss); doc.removeEventListener("keydown", escape); });
  }, [selected, frames]);
  return <>
    {isKnownArena(resolvedArena) && (
      <ArenaConnectorsLayer studioCtx={studioCtx} arena={resolvedArena} frames={frames} selected={selected} onSelect={setSelected} />
    )}
    {entries.map((entry) => <ReadyNavigationFrame key={entry.frame.uid} entry={entry} frames={frames} selected={selected} onSelect={setSelected} />)}
  </>;
});

function ReadyNavigationFrame(props: { entry: ViewRegistryEntry; frames: FrameTarget[]; selected?: string; onSelect: (id?: string) => void }) {
  const ready = useViewReady(props.entry);
  return ready ? <NavigationFrame {...props} view={props.entry.view} /> : null;
}

function NavigationFrame({ view, frames, selected, onSelect }: { view: ViewCtx; frames: FrameTarget[]; selected?: string; onSelect: (id?: string) => void }) {
  const studio = view.studioCtx;
  const { t } = useI18n();

  const zoom = useCanvasZoom(studio);
  const renderCount = useCanvasRenderCount(view);
  const variants = useViewVariants(view, useShallow((state) => [state.frames, state.global]));
  const recipe = React.useCallback<CanvasViewFieldRecipe>((field) => {
    field(view.site, "components");
    const pages = view.site.components.filter(isPageComponent);
    pages.forEach((page) => { field(page, "name", "pageMeta"); if (page.pageMeta) { field(page.pageMeta, "path"); } });
    frames.forEach(({ frame }) => { field(frame, "left", "top", "width", "height", "widthMode", "heightMode", "sourceFrame", "container"); if (frame.sourceFrame) { field(frame.sourceFrame, "width", "height", "widthMode", "heightMode"); } field(frame.container, "component"); });
    collectPageNavigations(view.arenaFrame().container.component, pages, (tpl) => view.effectiveCurrentVariantSetting(tpl).variantSettings, field);
  }, [view, frames, variants, renderCount]);
  const selectLinks = React.useCallback(() => collectPageNavigations(view.arenaFrame().container.component, view.site.components.filter(isPageComponent), (tpl) => view.effectiveCurrentVariantSetting(tpl).variantSettings), [view]);
  const links = useCanvasViewValue(view, recipe, selectLinks);
  const [measured, setMeasured] = React.useState<MeasuredLink[]>([]);
  const [hovered, setHovered] = React.useState<string>();
  const markerId = `navigation-${React.useId().replace(/:/g, "")}`;
  React.useEffect(() => {
    const prefix = `${view.arenaFrame().uuid}:`;
    if (selected?.startsWith(prefix) && !links?.some((link) => `${prefix}${link.id}` === selected)) { onSelect(undefined); }
  }, [view, links, selected, onSelect]);

  React.useLayoutEffect(() => {
    if (!links?.length) { setMeasured([]); return; }
    let active = true, pending: number | undefined, signature = "";
    let measuredScale = studio.viewportCtx?.scale();
    const frame = view.arenaFrame();
    const own = frames.find((item) => item.frame === frame);
    if (!own) { return; }
    const update = () => {
      pending = undefined;
      if (!active || view.disposeSignal.aborted || view.modelLifetime.aborted) { return; }
      // During a smooth zoom, DOM rectangles still use the animated scale while
      // ViewportCtx already holds its destination. Keep the route in canvas space
      // until both agree; the scaler itself moves the existing SVG with the pages.
      const viewport = studio.viewportCtx;
      const scaler = view.canvasCtx.$viewport()[0]?.closest(".canvas-editor__scaler");
      const matrix = scaler ? getComputedStyle(scaler).transform : "none";
      const renderedScale = matrix && matrix !== "none" ? new DOMMatrixReadOnly(matrix).a : viewport?.scale();
      if ((viewport?.isTransforming() && viewport.scale() !== measuredScale) || (renderedScale !== undefined && viewport && Math.abs(renderedScale - viewport.scale()) > 0.0001)) { schedule(); return; }
      const snapshot = new GeometrySnapshot();
      const rects = frames.map((target) => ({ target, rect: frameBounds(studio, target, snapshot), headers: frameHeaderBounds(studio, target, snapshot) }));
      const ownBounds = rects.find((item) => item.target === own);
      if (!ownBounds) { return; }
      measuredScale = viewport?.scale();
      const ownRect = ownBounds.rect;
      const next = links.flatMap((link): MeasuredLink[] => {
        const source = measureSource(view, link, ownRect, snapshot);
        const targets = rects.filter((item) => item.target.frame.container.component === link.target && item.target.frame !== frame);
        targets.sort((a, b) => Math.abs(getFrameWidth(a.target.frame) - getFrameWidth(frame)) - Math.abs(getFrameWidth(b.target.frame) - getFrameWidth(frame)) || Math.hypot(a.rect.left - ownRect.left, a.rect.top - ownRect.top) - Math.hypot(b.rect.left - ownRect.left, b.rect.top - ownRect.top));
        const destination = targets[0];
        if (!source || !destination) { return []; }
        return [{ link, source, target: destination.target, targetRect: destination.rect }];
      });
      const nextSignature = JSON.stringify([rects.map((r) => [r.rect, r.headers]), next.map((item) => [item.link.id, item.source, item.target?.frame.uuid, item.targetRect])]);
      if (nextSignature !== signature) {
        signature = nextSignature;
        for (const item of next) {
          if (item.targetRect && item.source.width > 0) {
            item.route = routeNavigation(item.source, ownBounds.rect, item.targetRect, rects.map((r) => r.rect), rects.flatMap((r) => r.headers));
          }
        }
        setMeasured(next);
      }
      // Native drag/resize manipulations update geometry between model commits.
      if (studio.draggingObjectStore.getState() || studio.transformingObjectStore.getState()) { schedule(); }
    };
    const doc = view.canvasCtx.$doc()[0];
    const observed = new Set<Element>([doc.body]);
    const observeElement = (elt: Element) => {
      if (!observed.has(elt)) {
        observed.add(elt);
        resize.observe(elt);
      }
    };
    const observeSourceLinks = () => {
      for (const link of links) {
        const [, elements] = view.maybeDomsForTpl(link.tpl, { ignoreFocusedCloneKey: true });
        for (const element of elements ?? []) {
          for (let parent: Element | null = element; parent && parent !== doc.body; parent = parent.parentElement) {
            observeElement(parent);
          }
        }
      }
    };
    let needsObserveLinks = false;
    const schedule = () => {
      if (active && pending === undefined) {
        pending = requestAnimationFrame(() => {
          if (needsObserveLinks) {
            needsObserveLinks = false;
            observeSourceLinks();
          }
          update();
        });
      }
    };
    const scheduleWithObserve = () => {
      needsObserveLinks = true;
      schedule();
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(doc.body);
    observeSourceLinks();
    const observer = new MutationObserver(scheduleWithObserve);
    observer.observe(doc.body, { subtree: true, childList: true, attributes: true, characterData: true });
    const frameObserver = new MutationObserver(schedule);
    for (const item of frames) {
      const viewport = item.view?.canvasCtx.$viewport()[0];
      if (viewport) {
        observeElement(viewport);
        const header = viewport.parentElement?.querySelector(".CanvasFrame__Label");
        if (header) {
          observeElement(header);
          frameObserver.observe(header, { subtree: true, childList: true, characterData: true, attributes: true });
        }
        for (let parent: Element | null = viewport; parent && !parent.classList.contains("canvas-editor__scaler"); parent = parent.parentElement) {
          frameObserver.observe(parent, { childList: true, attributes: true, attributeFilter: ["style", "class"] });
        }
      }
    }
    const stopViewport = subscribeViewport(
      studio,
      (state) => `${state.scale}:${state.isTransforming}`,
      schedule,
    );
    const stopDrag = studio.draggingObjectStore.subscribe(schedule);
    const stopTransform = studio.transformingObjectStore.subscribe(schedule);
    const viewStops = frames.flatMap((item) => {
      const targetView = item.view;
      if (!targetView) { return []; }
      return [
        targetView.initialRenderReadyStore.subscribe(scheduleWithObserve),
        ...(targetView.csEvaluator ? [targetView.csEvaluator.renderStatusStore.subscribe(scheduleWithObserve)] : []),
      ];
    });
    const stylesChanged = studio.styleChanged.add(schedule);
    const framesChanged = studio.framesChanged.add(schedule);
    doc.addEventListener("scroll", schedule, true);
    doc.addEventListener("load", schedule, true);
    doc.fonts?.addEventListener("loadingdone", schedule);
    const stop = () => {
      active = false;
      if (pending !== undefined) { cancelAnimationFrame(pending); }
      observer.disconnect(); frameObserver.disconnect(); resize.disconnect();
      stopViewport(); stopDrag(); stopTransform(); viewStops.forEach((s) => s()); stylesChanged.detach(); framesChanged.detach();
      doc.removeEventListener("scroll", schedule, true); view.disposeSignal.removeEventListener("abort", stop);
      doc.removeEventListener("load", schedule, true); doc.fonts?.removeEventListener("loadingdone", schedule);
      view.modelLifetime.removeEventListener("abort", stop);
    };
    view.disposeSignal.addEventListener("abort", stop, { once: true });
    view.modelLifetime.addEventListener("abort", stop, { once: true });
    schedule();
    return stop;
  }, [view, studio, frames, links, renderCount]);

  const title = (link: PageNavigation) => link.target?.name ?? t(link.kind === "external" ? "External link" : link.kind === "anchor" ? "In-page link" : "Dynamic navigation");
  const trigger = (link: PageNavigation) => link.event === "href" || link.event === "onClick" ? t("Click") : link.event === "onFinish" ? t("Submit successfully") : link.event;
  if (!links || view.disposeSignal.aborted || view.modelLifetime.aborted) { return null; }
  return <div className={styles.layer} data-test-id="canvas-navigation-links" onPointerDownCapture={(event) => event.stopPropagation()} onMouseDownCapture={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
    <svg className={styles.svg} aria-label={t("Page navigation connections")}>
      <defs><marker id={markerId} viewBox="0 0 10 10" refX={9} refY={5} markerUnits="userSpaceOnUse" markerWidth={7 / zoom} markerHeight={7 / zoom} orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" /></marker></defs>
      {(() => {
        const renderedMarkers = new Set<string>();
        return measured.map((item) => {
          const id = `${view.arenaFrame().uuid}:${item.link.id}`;
          const emphasis = selected === id || hovered === id;
          const faded = selected && selected !== id;
          const end = item.route?.points[item.route.points.length - 1];
          const markerKey = end ? `${end.x}:${end.y}` : "";
          const showMarker = emphasis || (!faded && (!markerKey || !renderedMarkers.has(markerKey)));
          if (showMarker && markerKey && !emphasis) { renderedMarkers.add(markerKey); }
          return item.route && <g key={id}>
            <path d={item.route.path} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" strokeWidth={emphasis ? 1.5 : 1} opacity={faded ? 0.18 : emphasis ? 1 : 0.55} markerEnd={showMarker ? `url(#${markerId})` : undefined} />
            <path className={styles.hit} d={item.route.path} fill="none" stroke="transparent" vectorEffect="non-scaling-stroke" strokeWidth={12} role="button" tabIndex={0} aria-label={`${trigger(item.link)} → ${title(item.link)}`} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); onSelect(selected === id ? undefined : id); }} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(id); } if (event.key === "Escape") { onSelect(undefined); } }} onMouseEnter={() => setHovered(id)} onMouseLeave={() => setHovered(undefined)} />
          </g>;
        });
      })()}
    </svg>
    {measured.map((item) => {
      const id = `${view.arenaFrame().uuid}:${item.link.id}`;
      const active = selected === id;
      if (!item.route || !active) { return null; }
      const point = item.route.label;
      return <div key={id} className={styles.label} style={{ left: point.x, top: point.y, transform: `translate(8px, -50%) scale(${1 / zoom})` }} onPointerDown={(event) => event.stopPropagation()} onMouseEnter={() => setHovered(id)} onMouseLeave={() => setHovered(undefined)} onKeyDown={(event) => { if (event.key === "Escape") { onSelect(undefined); } }}>
        <button className={styles.labelText} title={`${trigger(item.link)} → ${title(item.link)}`} onClick={() => onSelect(active ? undefined : id)}>
          {trigger(item.link)} → {title(item.link)}{item.link.conditional ? ` · ${t("Conditional navigation")}` : ""}
        </button>
        {active && !studio.isPublishedTemplate && <Button type="text" danger size="small" icon={<DeleteOutlined />} aria-label={t("Remove navigation")} title={t("Remove navigation")} disabled={!studio.canEditProject()} onClick={() => {
          void studio.change(() => { if (links && !view.disposeSignal.aborted && !view.modelLifetime.aborted) { item.link.remove(); } return ok(); }); onSelect(undefined);
        }} />}
      </div>;
    })}
  </div>;
}

interface MeasuredConnector {
  connector: CanvasFlowConnector;
  sourceName: string;
  targetName: string;
  route: NavigationRoute;
}

function measureConnectorSource(
  target: FrameTarget,
  outer: Rect,
  elementUuid?: string,
  tplByUuid?: ReadonlyMap<string, ReturnType<typeof flattenTpls>[number]>,
  snapshot?: GeometrySnapshot,
): Rect {
  if (elementUuid && target.view && !target.view.disposeSignal.aborted) {
    const tpl = tplByUuid
      ? tplByUuid.get(elementUuid)
      : flattenTpls(target.frame.container.component.tplTree).find((node) => node.uuid === elementUuid);
    if (tpl) {
      const [, doms] = target.view.maybeDomsForTpl(tpl, { ignoreFocusedCloneKey: true });
      const element = (doms ?? []).find((node) => node.isConnected);
      if (element) {
        const visible = measureElement(element, snapshot);
        if (visible && visible.width() > 0) {
          return {
            left: outer.left + visible.left(),
            top: outer.top + visible.top(),
            width: visible.width(),
            height: visible.height(),
          };
        }
      }
    }
  }
  return {
    left: outer.left + outer.width - 2,
    top: outer.top + outer.height / 2 - 1,
    width: 2,
    height: 2,
  };
}

function ArenaConnectorsLayer({
  studioCtx,
  arena,
  frames,
  selected,
  onSelect,
}: {
  studioCtx: StudioCtx;
  arena: Arena;
  frames: FrameTarget[];
  selected?: string;
  onSelect: (id?: string) => void;
}) {
  const { t } = useI18n();
  const zoom = useCanvasZoom(studioCtx);
  const metadataRaw = useStore(studioCtx.modelSnapshots.field(arena, "metadata"));
  const connectors = React.useMemo(() => readArenaConnectors(arena), [arena, metadataRaw, frames]);
  const [measured, setMeasured] = React.useState<MeasuredConnector[]>([]);
  const [hovered, setHovered] = React.useState<string>();
  const [editingId, setEditingId] = React.useState<string>();
  const [draftLabel, setDraftLabel] = React.useState<string>("");
  const markerId = `flow-connector-${React.useId().replace(/:/g, "")}`;

  React.useEffect(() => {
    if (selected?.startsWith("connector:") && !connectors.some((c) => `connector:${c.id}` === selected)) {
      onSelect(undefined);
    }
  }, [connectors, selected, onSelect]);

  React.useLayoutEffect(() => {
    if (!connectors.length) {
      setMeasured([]);
      return;
    }
    let active = true;
    let pending: number | undefined;
    let signature = "";
    const update = () => {
      pending = undefined;
      if (!active) { return; }
      const snapshot = new GeometrySnapshot();
      const rects = frames.map((target) => ({
        target,
        outer: frameBounds(studioCtx, target, snapshot),
        headers: frameHeaderBounds(studioCtx, target, snapshot),
      }));
      const rectsByUuid = new Map(rects.map((r) => [r.target.frame.uuid, r]));
      const tplMaps = new Map<string, Map<string, ReturnType<typeof flattenTpls>[number]>>();
      const getTplMap = (frameUuid: string, component: ArenaFrame["container"]["component"]) => {
        let byUuid = tplMaps.get(frameUuid);
        if (!byUuid) {
          byUuid = new Map(flattenTpls(component.tplTree).map((node) => [node.uuid, node]));
          tplMaps.set(frameUuid, byUuid);
        }
        return byUuid;
      };
      const allOuters = rects.map((r) => r.outer);
      const allHeaders = rects.flatMap((r) => r.headers);
      const next: MeasuredConnector[] = [];
      for (const connector of connectors) {
        const src = rectsByUuid.get(connector.sourceFrameUuid);
        const dst = rectsByUuid.get(connector.targetFrameUuid);
        if (!src || !dst) { continue; }
        const tplByUuid = connector.sourceElementUuid
          ? getTplMap(src.target.frame.uuid, src.target.frame.container.component)
          : undefined;
        const sourceRect = measureConnectorSource(src.target, src.outer, connector.sourceElementUuid, tplByUuid, snapshot);
        const route = routeNavigation(sourceRect, src.outer, dst.outer, allOuters, allHeaders);
        if (route) {
          next.push({
            connector,
            sourceName: src.target.frame.container.component.name || src.target.frame.name,
            targetName: dst.target.frame.container.component.name || dst.target.frame.name,
            route,
          });
        }
      }
      const nextSig = JSON.stringify(
        next.map((item) => [item.connector.id, item.connector.label, item.route.path]),
      );
      if (nextSig !== signature) {
        signature = nextSig;
        setMeasured(next);
      }
      if (studioCtx.draggingObjectStore.getState() || studioCtx.transformingObjectStore.getState()) {
        schedule();
      }
    };
    const schedule = () => {
      if (active && pending === undefined) {
        pending = requestAnimationFrame(update);
      }
    };
    const stopViewport = subscribeViewport(
      studioCtx,
      (state) => `${state.scale}:${state.isTransforming}`,
      schedule,
    );
    const stopDrag = studioCtx.draggingObjectStore.subscribe(schedule);
    const stopTransform = studioCtx.transformingObjectStore.subscribe(schedule);
    const framesChanged = studioCtx.framesChanged.add(schedule);
    const frameFieldStops = frames.flatMap((item) =>
      (["left", "top", "width", "height"] as const).map((prop) =>
        studioCtx.modelSnapshots.field(item.frame, prop).subscribe(schedule),
      ),
    );
    const resize = new ResizeObserver(schedule);
    for (const item of frames) {
      const viewport = item.view?.canvasCtx.$viewport()[0];
      if (viewport) {
        resize.observe(viewport);
      }
    }
    schedule();
    return () => {
      active = false;
      if (pending !== undefined) { cancelAnimationFrame(pending); }
      resize.disconnect();
      stopViewport();
      stopDrag();
      stopTransform();
      framesChanged.detach();
      frameFieldStops.forEach((unsub) => unsub());
    };
  }, [studioCtx, frames, connectors]);

  if (!connectors.length) {
    return null;
  }

  return (
    <div
      className={styles.layer}
      data-test-id="canvas-navigation-links"
      onPointerDownCapture={(event) => event.stopPropagation()}
      onMouseDownCapture={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <svg className={styles.svg} aria-label="Flow connectors">
        <defs>
          <marker
            id={markerId}
            viewBox="0 0 10 10"
            refX={9}
            refY={5}
            markerUnits="userSpaceOnUse"
            markerWidth={7 / zoom}
            markerHeight={7 / zoom}
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
          </marker>
        </defs>
        {measured.map((item) => {
          const id = `connector:${item.connector.id}`;
          const emphasis = selected === id || hovered === id;
          const faded = selected && selected !== id;
          const label = item.connector.label
            ? `${item.connector.label} (${item.sourceName} → ${item.targetName})`
            : `${item.sourceName} → ${item.targetName}`;
          return (
            <g key={id}>
              <path
                d={item.route.path}
                fill="none"
                stroke="currentColor"
                vectorEffect="non-scaling-stroke"
                strokeWidth={emphasis ? 2 : 1.25}
                opacity={faded ? 0.2 : emphasis ? 1 : 0.72}
                markerEnd={`url(#${markerId})`}
              />
              <path
                className={styles.hit}
                d={item.route.path}
                fill="none"
                stroke="transparent"
                vectorEffect="non-scaling-stroke"
                strokeWidth={12}
                role="button"
                tabIndex={0}
                aria-label={label}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  setEditingId(undefined);
                  onSelect(selected === id ? undefined : id);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelect(id);
                  }
                  if (event.key === "Escape") {
                    onSelect(undefined);
                  }
                }}
                onMouseEnter={() => setHovered(id)}
                onMouseLeave={() => setHovered(undefined)}
              />
            </g>
          );
        })}
      </svg>
      {measured.map((item) => {
        const id = `connector:${item.connector.id}`;
        const active = selected === id;
        const isEditing = editingId === item.connector.id;
        if (!item.connector.label && !active) {
          return null;
        }
        const point = item.route.label;
        const commitLabel = () => {
          setEditingId(undefined);
          void studioCtx.change(() => {
            updateArenaConnector(arena, item.connector.id, { label: draftLabel });
            return ok();
          });
        };
        return (
          <div
            key={id}
            className={styles.label}
            style={{
              left: point.x,
              top: point.y,
              transform: `translate(-50%, -50%) scale(${1 / zoom})`,
            }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseEnter={() => setHovered(id)}
            onMouseLeave={() => setHovered(undefined)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setEditingId(undefined);
                onSelect(undefined);
              }
            }}
          >
            {isEditing ? (
              <>
                <Input
                  size="small"
                  autoFocus
                  value={draftLabel}
                  placeholder="Connector label"
                  style={{ width: 160 }}
                  onChange={(e) => setDraftLabel(e.target.value)}
                  onPressEnter={commitLabel}
                  onBlur={commitLabel}
                />
                <Button
                  type="text"
                  size="small"
                  icon={<CheckOutlined />}
                  aria-label={t("Save")}
                  onClick={commitLabel}
                />
              </>
            ) : (
              <>
                <button
                  className={styles.labelText}
                  onClick={() => {
                    setEditingId(undefined);
                    onSelect(active ? undefined : id);
                  }}
                >
                  {item.connector.label || `${item.sourceName} → ${item.targetName}`}
                </button>
                {active && !studioCtx.isPublishedTemplate && (
                  <>
                    <Button
                      type="text"
                      size="small"
                      icon={<EditOutlined />}
                      aria-label={t("Edit")}
                      disabled={!studioCtx.canEditProject()}
                      onClick={() => {
                        setDraftLabel(item.connector.label ?? "");
                        setEditingId(item.connector.id);
                      }}
                    />
                    <Button
                      type="text"
                      danger
                      size="small"
                      icon={<DeleteOutlined />}
                      aria-label={t("Delete")}
                      disabled={!studioCtx.canEditProject()}
                      onClick={() => {
                        void studioCtx.change(() => {
                          deleteArenaConnector(arena, item.connector.id);
                          return ok();
                        });
                        onSelect(undefined);
                      }}
                    />
                  </>
                )}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
