import { subscribeViewport } from "@/wab/client/studio-ctx/viewport-state";
import type { ViewCtx } from "@/wab/client/studio-ctx/view-ctx";
import { Box } from "@/wab/shared/geom";
import React from "react";

function samePlacement(
  a: React.CSSProperties,
  b: React.CSSProperties,
): boolean {
  return (
    a.left === b.left &&
    a.top === b.top &&
    a.transform === b.transform &&
    a.pointerEvents === b.pointerEvents &&
    a.visibility === b.visibility
  );
}

/** Keep canvas labels away from text and controls; crowded labels let clicks pass through. */
export function useTagPlacement(
  tagRef: React.RefObject<HTMLElement | null>,
  width: number,
  zoom: number,
  viewCtx?: ViewCtx,
) {
  const [placement, setPlacement] = React.useState<React.CSSProperties>({
    visibility: "hidden",
    pointerEvents: "none",
  });
  const observersRef = React.useRef<{
    mutations: MutationObserver;
    resize: ResizeObserver;
    observedToolbars: Set<HTMLElement>;
  } | null>(null);
  const measureRef = React.useRef<() => void>(() => undefined);

  const measure = React.useCallback(() => {
    const tag = tagRef.current;
    const container = tag?.parentElement;
    const parent = container?.parentElement;
    const observers = observersRef.current;
    if (
      !tag ||
      !container ||
      !parent ||
      !viewCtx ||
      !observers ||
      viewCtx.isDisposed === true ||
      viewCtx.disposeSignal?.aborted === true
    ) {
      return;
    }
    const viewportCtx = viewCtx.viewportCtx;
    if (!viewportCtx) {
      return;
    }
    let iframe: HTMLIFrameElement;
    let doc: Document;
    try {
      iframe = viewCtx.canvasCtx.viewport();
      doc = viewCtx.canvasCtx.doc();
    } catch {
      return;
    }
    if (!iframe || !doc) {
      return;
    }
    const toolbarSelector =
      "[data-content-editor-mode], [data-content-editor-entry]";
    const overlay =
      tag.closest(".canvas-editor__canvas-container") ?? tag.ownerDocument.body;
    const { mutations, resize, observedToolbars } = observers;
    const compute = () => {
      const bounds = parent.getBoundingClientRect();
      const frameBounds = iframe.getBoundingClientRect();
      const scale = frameBounds.width / iframe.clientWidth;
      if (!Number.isFinite(scale) || scale <= 0) {
        setPlacement((current) =>
          current.visibility === "hidden" && current.pointerEvents === "none"
            ? current
            : { visibility: "hidden", pointerEvents: "none" },
        );
        return;
      }
      const canvasBounds = viewportCtx.clipperBox();
      const matchedToolbars = Array.from(
        overlay.querySelectorAll<HTMLElement>(toolbarSelector),
      );
      const matchedToolbarSet = new Set(matchedToolbars);
      for (const prev of observedToolbars) {
        if (!matchedToolbarSet.has(prev) || !prev.isConnected) {
          resize.unobserve(prev);
          observedToolbars.delete(prev);
        }
      }
      const toolbars = matchedToolbars.filter((element) => {
        if (!observedToolbars.has(element)) {
          observedToolbars.add(element);
          mutations.observe(element, {
            attributes: true,
            attributeFilter: ["style", "class"],
          });
          resize.observe(element);
        }
        const css =
          element.ownerDocument.defaultView?.getComputedStyle(element);
        return css?.visibility !== "hidden" && css?.display !== "none";
      });
      const toolbarBounds = toolbars
        .map((element) => element.getBoundingClientRect())
        .filter((rect) => rect.width > 0 && rect.height > 0);
      const padding = toolbarBounds.length
        ? viewCtx.studioCtx.canvasZoomPadding()
        : undefined;
      const safeBounds = {
        left: canvasBounds.left() + (padding?.left ?? 0),
        right: canvasBounds.right() - (padding?.right ?? 0),
        top: canvasBounds.top() + (padding ? 60 : 0),
        bottom: canvasBounds.bottom() - (padding?.bottom ?? 0),
      };
      const w = tag.offsetWidth;
      const h = tag.offsetHeight + 5;
      const left = Math.min(0, width * zoom - w);
      const candidates = toolbarBounds.length
        ? [
            { left, top: -h },
            // Keep the label horizontally associated with its node. When the
            // content toolbar overlaps it, stack the label above the toolbar.
            ...toolbarBounds.map((rect) => ({
              left: Math.max(
                safeBounds.left - bounds.left,
                Math.min(left, safeBounds.right - bounds.left - w),
              ),
              top: rect.top - bounds.top - h - 8,
            })),
          ]
        : [
            { left, top: -h },
            { left, top: bounds.height + 5 },
            { left: bounds.width + 5, top: 0 },
            { left: -w - 5, top: 0 },
          ];
      const collides = (candidate: { left: number; top: number }) => {
        const x = bounds.left + candidate.left;
        const y = bounds.top + candidate.top;
        if (
          x < safeBounds.left ||
          y < safeBounds.top ||
          x + w > safeBounds.right ||
          y + h > safeBounds.bottom ||
          toolbarBounds.some((rect) =>
            Box.fromRect({
              left: x,
              top: y,
              width: w,
              height: h,
            }).intersects(
              Box.fromRect({
                left: rect.left - 4,
                top: rect.top - 4,
                width: rect.width + 8,
                height: rect.height + 8,
              }),
            ),
          )
        ) {
          return true;
        }
        return [0.1, 0.5, 0.9].some((dx) =>
          [0.2, 0.8].some((dy) => {
            const px = (x + w * dx - frameBounds.left) / scale;
            const py = (y + h * dy - frameBounds.top) / scale;
            const element = viewCtx.canvasCtx.getActualTargetUnderCanvasOverlay(
              px,
              py,
            );
            return (
              !!element &&
              (!!element.closest(
                'button,a,input,select,textarea,[role="tab"],[role="button"]',
              ) ||
                [...element.childNodes].some((node) => {
                  if (
                    node.nodeType !== Node.TEXT_NODE ||
                    !node.textContent?.trim()
                  ) {
                    return false;
                  }
                  const range = doc.createRange();
                  range.selectNodeContents(node);
                  return [...range.getClientRects()].some(
                    (rect) =>
                      px >= rect.left &&
                      px <= rect.right &&
                      py >= rect.top &&
                      py <= rect.bottom,
                  );
                }))
            );
          }),
        );
      };
      const safe = candidates.find((candidate) => !collides(candidate));
      const next: React.CSSProperties = {
        ...(safe ?? candidates[0]),
        transform: "none",
        pointerEvents: safe ? "auto" : "none",
        visibility: safe ? "visible" : "hidden",
      };
      setPlacement((current) =>
        samePlacement(current, next) ? current : next,
      );
    };
    compute();
  }, [tagRef, width, zoom, viewCtx]);

  // Attach observers once per label/viewCtx lifetime and run the latest measurement
  // before paint so a new node never uses the previous node's placement.
  React.useLayoutEffect(() => {
    const tag = tagRef.current;
    const container = tag?.parentElement;
    if (
      !tag ||
      !container ||
      !viewCtx ||
      viewCtx.isDisposed === true ||
      viewCtx.disposeSignal?.aborted === true
    ) {
      return;
    }
    const overlay =
      tag.closest(".canvas-editor__canvas-container") ?? tag.ownerDocument.body;
    const mutations = new MutationObserver(() => measureRef.current());
    const resize = new ResizeObserver(() => measureRef.current());
    const observedToolbars = new Set<HTMLElement>();
    observersRef.current = { mutations, resize, observedToolbars };
    mutations.observe(overlay, { childList: true });
    mutations.observe(container, { childList: true, subtree: true });
    resize.observe(tag);
    resize.observe(overlay);
    const clipper = overlay.querySelector(".canvas-editor__canvas-clipper");
    let scrollRafId: number | undefined;
    const handleScroll = () => {
      if (scrollRafId !== undefined) {
        return;
      }
      scrollRafId = requestAnimationFrame(() => {
        scrollRafId = undefined;
        measureRef.current();
      });
    };
    clipper?.addEventListener("scroll", handleScroll, { passive: true });
    const stopScroll = subscribeViewport(
      viewCtx.studioCtx,
      (state) => state.scroll,
      handleScroll,
    );
    const stopScale = subscribeViewport(
      viewCtx.studioCtx,
      (state) => state.scale,
      handleScroll,
    );
    return () => {
      if (scrollRafId !== undefined) {
        cancelAnimationFrame(scrollRafId);
      }
      stopScroll();
      stopScale();
      clipper?.removeEventListener("scroll", handleScroll);
      observersRef.current = null;
      observedToolbars.clear();
      mutations.disconnect();
      resize.disconnect();
    };
  }, [tagRef, viewCtx]);

  React.useLayoutEffect(() => {
    measureRef.current = measure;
    measure();
  });
  return placement;
}
