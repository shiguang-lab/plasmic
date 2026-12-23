export interface SvgAlphaMask {
  width: number;
  height: number;
  alpha: Uint8Array;
}

export type SvgAlphaMaskEntry =
  | { status: "loading" }
  | { status: "error"; retryAt: number }
  | { status: "ready"; mask: SvgAlphaMask };

export interface ImageHitPoint {
  u: number;
  v: number;
  contentWidth: number;
  contentHeight: number;
}

const MIN_SVG_OVERLAY_LONG_SIDE = 120;
const MIN_SVG_OVERLAY_SHORT_SIDE = 16;
const MAX_MASK_DIMENSION = 1600;
const MAX_CACHE_ENTRIES = 32;
const ERROR_RETRY_MS = 10_000;
const FETCH_TIMEOUT_MS = 15_000;
const BASE_HIT_RADIUS_CSS_PX = 4;
const MAX_HIT_RADIUS_CSS_PX = 24;
const MAX_MASK_HIT_RADIUS_PX = 24;
const ALPHA_HIT_THRESHOLD = 16;

const INTERACTIVE_OR_MEDIA_TAGS = new Set([
  "A",
  "BUTTON",
  "CANVAS",
  "IFRAME",
  "IMG",
  "INPUT",
  "SELECT",
  "SVG",
  "TEXTAREA",
  "VIDEO",
]);

const PROTECTED_ROOT_CLASSES = [
  "__wab_root",
  "__wab_val_root",
  "__wab_user-body",
];

const svgMaskCache = new Map<string, SvgAlphaMaskEntry>();

function touchCacheEntry(src: string, entry: SvgAlphaMaskEntry) {
  svgMaskCache.delete(src);
  svgMaskCache.set(src, entry);
  while (svgMaskCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = svgMaskCache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    svgMaskCache.delete(oldestKey);
  }
}

function parseAlpha(raw: string): number {
  const trimmed = raw.trim();
  if (trimmed.endsWith("%")) {
    return Number.parseFloat(trimmed) / 100;
  }
  return Number.parseFloat(trimmed);
}

export function isTransparentColor(value: string | undefined | null): boolean {
  if (!value) {
    return true;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "" || normalized === "transparent") {
    return true;
  }
  const slashMatch = normalized.match(/\(\s*[^/]+\/\s*([^)]+)\)/);
  if (slashMatch) {
    const alpha = parseAlpha(slashMatch[1]);
    return Number.isFinite(alpha) && alpha <= 0;
  }
  const commaMatch = normalized.match(
    /^(?:rgba|hsla)\(\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*([^)]+)\)$/,
  );
  if (commaMatch) {
    const alpha = parseAlpha(commaMatch[1]);
    return Number.isFinite(alpha) && alpha <= 0;
  }
  return false;
}

export function isSvgImageSrc(src: string | undefined | null): boolean {
  if (!src) {
    return false;
  }
  const trimmed = src.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed.toLowerCase().startsWith("data:image/svg+xml")) {
    return true;
  }
  try {
    return new URL(trimmed, "http://localhost").pathname
      .toLowerCase()
      .endsWith(".svg");
  } catch {
    return false;
  }
}

export function computeHitRadiusCssPx(canvasScale = 1): number {
  const safeScale =
    Number.isFinite(canvasScale) && canvasScale > 0 ? canvasScale : 1;
  return Math.min(
    Math.max(BASE_HIT_RADIUS_CSS_PX / safeScale, BASE_HIT_RADIUS_CSS_PX),
    MAX_HIT_RADIUS_CSS_PX,
  );
}

export function clearSvgAlphaMaskCacheForTests() {
  svgMaskCache.clear();
}

function parseObjectPositionToken(
  token: string | undefined,
  extraSpace: number,
  fallbackFraction: number,
): number {
  if (!token) {
    return extraSpace * fallbackFraction;
  }
  const normalized = token.trim().toLowerCase();
  if (normalized === "left" || normalized === "top") {
    return 0;
  }
  if (normalized === "right" || normalized === "bottom") {
    return extraSpace;
  }
  if (normalized === "center") {
    return extraSpace * 0.5;
  }
  if (normalized.endsWith("%")) {
    const pct = Number.parseFloat(normalized);
    return Number.isFinite(pct) ? extraSpace * (pct / 100) : extraSpace * 0.5;
  }
  if (normalized.endsWith("px")) {
    const px = Number.parseFloat(normalized);
    return Number.isFinite(px) ? px : extraSpace * 0.5;
  }
  return extraSpace * fallbackFraction;
}

function resolveObjectPositionParts(
  objectPosition: string,
): [string | undefined, string | undefined] {
  const parts = (objectPosition || "50% 50%")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const first = parts[0]?.toLowerCase();
  const second = parts[1]?.toLowerCase();
  if (first === "top" || first === "bottom") {
    return [second, first];
  }
  if (second === "left" || second === "right") {
    return [second, first];
  }
  return [parts[0], parts[1]];
}

export function computeImageHitPoint(
  clientX: number,
  clientY: number,
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  naturalWidth: number,
  naturalHeight: number,
  objectFit: string,
  objectPosition: string,
  padding?: { top: number; right: number; bottom: number; left: number },
): ImageHitPoint | undefined {
  const padLeft = Math.max(padding?.left ?? 0, 0);
  const padRight = Math.max(padding?.right ?? 0, 0);
  const padTop = Math.max(padding?.top ?? 0, 0);
  const padBottom = Math.max(padding?.bottom ?? 0, 0);
  const boxLeft = rect.left + padLeft;
  const boxTop = rect.top + padTop;
  const boxWidth = rect.width - padLeft - padRight;
  const boxHeight = rect.height - padTop - padBottom;
  if (boxWidth <= 0 || boxHeight <= 0) {
    return undefined;
  }
  const natW = naturalWidth > 0 ? naturalWidth : boxWidth;
  const natH = naturalHeight > 0 ? naturalHeight : boxHeight;
  const fit = (objectFit || "fill").trim().toLowerCase();

  let drawW = boxWidth;
  let drawH = boxHeight;

  if (fit === "contain") {
    const scale = Math.min(boxWidth / natW, boxHeight / natH);
    drawW = natW * scale;
    drawH = natH * scale;
  } else if (fit === "cover") {
    const scale = Math.max(boxWidth / natW, boxHeight / natH);
    drawW = natW * scale;
    drawH = natH * scale;
  } else if (fit === "none") {
    drawW = natW;
    drawH = natH;
  } else if (fit === "scale-down") {
    const scale = Math.min(1, boxWidth / natW, boxHeight / natH);
    drawW = natW * scale;
    drawH = natH * scale;
  }

  const [posX, posY] = resolveObjectPositionParts(objectPosition);
  const offsetX =
    fit === "fill" ? 0 : parseObjectPositionToken(posX, boxWidth - drawW, 0.5);
  const offsetY =
    fit === "fill" ? 0 : parseObjectPositionToken(posY, boxHeight - drawH, 0.5);

  const localX = clientX - boxLeft - offsetX;
  const localY = clientY - boxTop - offsetY;
  const u = localX / drawW;
  const v = localY / drawH;

  if (u < 0 || u > 1 || v < 0 || v > 1) {
    return undefined;
  }
  return { u, v, contentWidth: drawW, contentHeight: drawH };
}

export function hitTestAlphaMask(
  mask: SvgAlphaMask,
  hitPoint: ImageHitPoint | undefined,
  hitRadiusCssPx = BASE_HIT_RADIUS_CSS_PX,
): boolean {
  if (!hitPoint || mask.width <= 0 || mask.height <= 0) {
    return false;
  }
  const cx = Math.floor(
    Math.min(Math.max(hitPoint.u * mask.width, 0), mask.width - 1),
  );
  const cy = Math.floor(
    Math.min(Math.max(hitPoint.v * mask.height, 0), mask.height - 1),
  );
  const rx = Math.min(
    Math.max(
      Math.ceil(
        (hitRadiusCssPx * mask.width) / Math.max(hitPoint.contentWidth, 1),
      ),
      1,
    ),
    MAX_MASK_HIT_RADIUS_PX,
  );
  const ry = Math.min(
    Math.max(
      Math.ceil(
        (hitRadiusCssPx * mask.height) / Math.max(hitPoint.contentHeight, 1),
      ),
      1,
    ),
    MAX_MASK_HIT_RADIUS_PX,
  );

  const minX = Math.max(0, cx - rx);
  const maxX = Math.min(mask.width - 1, cx + rx);
  const minY = Math.max(0, cy - ry);
  const maxY = Math.min(mask.height - 1, cy + ry);

  for (let py = minY; py <= maxY; py++) {
    const dy = (py - cy) / ry;
    const dy2 = dy * dy;
    const rowOffset = py * mask.width;
    for (let px = minX; px <= maxX; px++) {
      const dx = (px - cx) / rx;
      if (dx * dx + dy2 <= 1 && mask.alpha[rowOffset + px] > ALPHA_HIT_THRESHOLD) {
        return true;
      }
    }
  }
  return false;
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to decode SVG image"));
    img.src = src;
  });
}

async function rasterizeSvgAlphaMask(
  src: string,
  fallbackWidth: number,
  fallbackHeight: number,
): Promise<SvgAlphaMask> {
  let objectUrl: string | undefined;
  try {
    let imageSrc = src;
    if (!src.toLowerCase().startsWith("data:image/svg+xml")) {
      const fetchInit: RequestInit = { mode: "cors", credentials: "omit" };
      if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
        fetchInit.signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
      }
      const response = await fetch(src, fetchInit);
      if (!response.ok) {
        throw new Error(`SVG fetch failed with status ${response.status}`);
      }
      const svgText = await response.text();
      objectUrl = URL.createObjectURL(
        new Blob([svgText], { type: "image/svg+xml" }),
      );
      imageSrc = objectUrl;
    }

    const img = await loadHtmlImage(imageSrc);
    const natW = Math.max(img.naturalWidth || fallbackWidth, 1);
    const natH = Math.max(img.naturalHeight || fallbackHeight, 1);
    const scale = Math.min(1, MAX_MASK_DIMENSION / Math.max(natW, natH));
    const width = Math.max(1, Math.round(natW * scale));
    const height = Math.max(1, Math.round(natH * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      throw new Error("2D canvas context unavailable");
    }
    ctx.drawImage(img, 0, 0, width, height);
    const rgba = ctx.getImageData(0, 0, width, height).data;
    const alpha = new Uint8Array(width * height);
    for (let i = 0; i < alpha.length; i++) {
      alpha[i] = rgba[i * 4 + 3];
    }
    return { width, height, alpha };
  } finally {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

export function getOrLoadSvgAlphaMask(
  src: string,
  fallbackWidth: number,
  fallbackHeight: number,
): SvgAlphaMaskEntry {
  const cached = svgMaskCache.get(src);
  if (
    cached &&
    (cached.status !== "error" || Date.now() < cached.retryAt)
  ) {
    touchCacheEntry(src, cached);
    return cached;
  }
  const pending: SvgAlphaMaskEntry = { status: "loading" };
  touchCacheEntry(src, pending);
  void rasterizeSvgAlphaMask(src, fallbackWidth, fallbackHeight)
    .then((mask) => {
      touchCacheEntry(src, { status: "ready", mask });
    })
    .catch(() => {
      touchCacheEntry(src, {
        status: "error",
        retryAt: Date.now() + ERROR_RETRY_MS,
      });
    });
  return pending;
}

function hasVisibleBorder(style: CSSStyleDeclaration): boolean {
  const sides = ["Top", "Right", "Bottom", "Left"] as const;
  return sides.some((side) => {
    const width = Number.parseFloat(
      style[`border${side}Width` as keyof CSSStyleDeclaration] as string,
    );
    const borderStyle = (
      (style[`border${side}Style` as keyof CSSStyleDeclaration] as string) || ""
    )
      .trim()
      .toLowerCase();
    const borderColor = style[
      `border${side}Color` as keyof CSSStyleDeclaration
    ] as string;
    return (
      width > 0 &&
      borderStyle !== "" &&
      borderStyle !== "none" &&
      borderStyle !== "hidden" &&
      !isTransparentColor(borderColor)
    );
  });
}

function hasVisibleStylePaint(style: CSSStyleDeclaration): boolean {
  if (!isTransparentColor(style.backgroundColor)) {
    return true;
  }
  if (style.backgroundImage && style.backgroundImage !== "none") {
    return true;
  }
  if (hasVisibleBorder(style)) {
    return true;
  }
  if (style.boxShadow && style.boxShadow !== "none") {
    return true;
  }
  const outlineStyle = (style.outlineStyle || "").trim().toLowerCase();
  if (
    outlineStyle !== "" &&
    outlineStyle !== "none" &&
    Number.parseFloat(style.outlineWidth) > 0 &&
    !isTransparentColor(style.outlineColor)
  ) {
    return true;
  }
  const webkitBackdropFilter = (
    style as CSSStyleDeclaration & { webkitBackdropFilter?: string }
  ).webkitBackdropFilter;
  if (
    (style.backdropFilter && style.backdropFilter !== "none") ||
    (webkitBackdropFilter && webkitBackdropFilter !== "none")
  ) {
    return true;
  }
  return false;
}

function hasVisiblePseudoSurface(elt: Element, view: Window): boolean {
  for (const pseudo of ["::before", "::after"] as const) {
    const pseudoStyle = view.getComputedStyle(elt, pseudo);
    const content = (pseudoStyle.content || "").trim();
    const lowered = content.toLowerCase();
    if (content === "" || lowered === "none" || lowered === "normal") {
      continue;
    }
    if (content !== '""' && content !== "''") {
      return true;
    }
    if (hasVisibleStylePaint(pseudoStyle)) {
      return true;
    }
  }
  return false;
}

function hasVisibleBoxSurface(elt: Element, style: CSSStyleDeclaration): boolean {
  if (hasVisibleStylePaint(style)) {
    return true;
  }
  for (let i = 0; i < elt.childNodes.length; i++) {
    const child = elt.childNodes[i];
    if (child.nodeType === 3 && child.textContent?.trim()) {
      return true;
    }
  }
  return false;
}

function hasNonTranslateTransform(style: CSSStyleDeclaration): boolean {
  const transform = (style.transform || "").trim().toLowerCase();
  if (!transform || transform === "none") {
    return false;
  }
  if (transform.startsWith("matrix(")) {
    const values = transform
      .slice("matrix(".length, -1)
      .split(",")
      .map((part) => Number.parseFloat(part.trim()));
    if (values.length === 6 && values.every(Number.isFinite)) {
      const [a, b, c, d] = values;
      return a !== 1 || b !== 0 || c !== 0 || d !== 1;
    }
  }
  if (typeof DOMMatrix !== "undefined") {
    try {
      const matrix = new DOMMatrix(style.transform);
      return (
        !matrix.is2D ||
        matrix.a !== 1 ||
        matrix.b !== 0 ||
        matrix.c !== 0 ||
        matrix.d !== 1
      );
    } catch {
      return true;
    }
  }
  return !/^translate(?:3d|x|y)?\(/.test(transform);
}

function isProtectedRoot(elt: Element): boolean {
  const tag = elt.tagName.toUpperCase();
  if (tag === "HTML" || tag === "BODY") {
    return true;
  }
  return PROTECTED_ROOT_CLASSES.some((cls) => elt.classList.contains(cls));
}

function isOverlayPositioned(elt: Element, view: Window): boolean {
  const ownPos = view.getComputedStyle(elt).position;
  if (ownPos === "absolute" || ownPos === "fixed") {
    return true;
  }
  let ancestor = elt.parentElement;
  while (ancestor && !isProtectedRoot(ancestor)) {
    const style = view.getComputedStyle(ancestor);
    if (hasVisibleBoxSurface(ancestor, style)) {
      return false;
    }
    if (style.position === "absolute" || style.position === "fixed") {
      return true;
    }
    ancestor = ancestor.parentElement;
  }
  return false;
}

export function isTransparentOverlayContainer(
  elt: Element,
  view: Window,
): boolean {
  if (elt.nodeType !== 1 || isProtectedRoot(elt)) {
    return false;
  }
  if (elt.namespaceURI === "http://www.w3.org/2000/svg") {
    return false;
  }
  if (INTERACTIVE_OR_MEDIA_TAGS.has(elt.tagName.toUpperCase())) {
    return false;
  }
  if (elt.children.length === 0) {
    return false;
  }
  const style = view.getComputedStyle(elt);
  if (style.position !== "absolute" && style.position !== "fixed") {
    return false;
  }
  return !hasVisibleBoxSurface(elt, style) && !hasVisiblePseudoSurface(elt, view);
}

export function isTransparentSvgOverlayImage(
  elt: Element,
  clientX: number,
  clientY: number,
  view: Window,
  options: {
    getMask?: (
      src: string,
      fallbackWidth: number,
      fallbackHeight: number,
    ) => SvgAlphaMaskEntry;
    hitRadiusCssPx?: number;
  } = {},
): boolean {
  const getMask = options.getMask ?? getOrLoadSvgAlphaMask;
  if (elt.tagName.toUpperCase() !== "IMG") {
    return false;
  }
  const img = elt as HTMLImageElement;
  const src = img.currentSrc || img.getAttribute("src") || "";
  if (!isSvgImageSrc(src)) {
    return false;
  }
  if (!isOverlayPositioned(elt, view)) {
    return false;
  }
  const style = view.getComputedStyle(elt);
  if (hasVisibleBoxSurface(elt, style) || hasNonTranslateTransform(style)) {
    return false;
  }
  const rect = elt.getBoundingClientRect();
  const longSide = Math.max(rect.width, rect.height);
  const shortSide = Math.min(rect.width, rect.height);
  if (
    longSide < MIN_SVG_OVERLAY_LONG_SIDE ||
    shortSide < MIN_SVG_OVERLAY_SHORT_SIDE
  ) {
    return false;
  }
  const entry = getMask(src, rect.width, rect.height);
  if (entry.status !== "ready") {
    return false;
  }
  const hitPoint = computeImageHitPoint(
    clientX,
    clientY,
    rect,
    img.naturalWidth || entry.mask.width,
    img.naturalHeight || entry.mask.height,
    style.objectFit,
    style.objectPosition,
    {
      top: Number.parseFloat(style.paddingTop) || 0,
      right: Number.parseFloat(style.paddingRight) || 0,
      bottom: Number.parseFloat(style.paddingBottom) || 0,
      left: Number.parseFloat(style.paddingLeft) || 0,
    },
  );
  return !hitTestAlphaMask(entry.mask, hitPoint, options.hitRadiusCssPx);
}

export function pickCanvasTargetFromStack(
  elements: readonly Element[],
  clientX: number,
  clientY: number,
  view: Window,
  options: {
    isCanvasOverlay: (elt: Element) => boolean;
    getSvgAlphaMask?: (
      src: string,
      fallbackWidth: number,
      fallbackHeight: number,
    ) => SvgAlphaMaskEntry;
    canvasScale?: number;
  },
): Element | undefined {
  const candidates = elements.filter((elt) => !options.isCanvasOverlay(elt));
  const hitRadiusCssPx = computeHitRadiusCssPx(options.canvasScale);
  for (let i = 0; i < candidates.length; i++) {
    const elt = candidates[i];
    const hasUnderlyingCandidate = i < candidates.length - 1;
    if (
      hasUnderlyingCandidate &&
      isTransparentSvgOverlayImage(elt, clientX, clientY, view, {
        getMask: options.getSvgAlphaMask,
        hitRadiusCssPx,
      })
    ) {
      continue;
    }
    if (hasUnderlyingCandidate && isTransparentOverlayContainer(elt, view)) {
      continue;
    }
    return elt;
  }
  return undefined;
}
