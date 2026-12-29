import type { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import {
  type ExportFormat,
  type LayerExportFailure,
  type LayerExportItem,
  type LayerExportPayload,
  type LayerExportProgress,
  type LayerExportResult,
} from "@/wab/shared/export-settings";
import { zipSync } from "fflate";
import { domToCanvas, domToSvg } from "modern-screenshot";
import { PDFDocument } from "pdf-lib";

const MAX_EXPORT_SIDE = 16384;
const MAX_EXPORT_PIXELS = 40_000_000;
const MAX_PREVIEW_EDGE = 1024;

type ProgressListener = (progress: LayerExportProgress) => void;
const progressListeners = new Set<ProgressListener>();
const activeControllers = new Map<string, AbortController>();

export function subscribeWebLayerExportProgress(
  listener: ProgressListener,
): () => void {
  progressListeners.add(listener);
  return () => {
    progressListeners.delete(listener);
  };
}

function emitProgress(progress: LayerExportProgress) {
  for (const listener of progressListeners) {
    listener(progress);
  }
}

export function cancelWebLayerExport(requestId: string): boolean {
  const controller = activeControllers.get(requestId);
  if (!controller) {
    return false;
  }
  controller.abort();
  return true;
}

export function sanitizeRelativeExportPath(
  rawPath: string,
  format: ExportFormat,
): string {
  const ext = format === "jpeg" ? "jpg" : format;
  const cleaned = String(rawPath || "export")
    .replace(/\\/g, "/")
    .split("/")
    .map((part) =>
      part
        .trim()
        .replace(/[<>:"|?*\x00-\x1f]/g, "-")
        .replace(/^\.+$/, ""),
    )
    .filter((part) => part && part !== "." && part !== "..");
  if (!cleaned.length) {
    return `export.${ext}`;
  }
  const last = cleaned[cleaned.length - 1];
  const hasExt = /\.(png|jpe?g|webp|pdf|svg)$/i.test(last);
  cleaned[cleaned.length - 1] = hasExt
    ? last.replace(/\.(png|jpe?g|webp|pdf|svg)$/i, `.${ext}`)
    : `${last}.${ext}`;
  return cleaned.join("/");
}

function dedupePath(relPath: string, used: Set<string>): string {
  const key = relPath.toLowerCase();
  if (!used.has(key)) {
    used.add(key);
    return relPath;
  }
  const match = /^(.*?)(\.[^./]+)?$/.exec(relPath);
  const stem = match ? match[1] : relPath;
  const ext = match?.[2] ?? "";
  let i = 2;
  while (used.has(`${stem}-${i}${ext}`.toLowerCase())) {
    i += 1;
  }
  const next = `${stem}-${i}${ext}`;
  used.add(next.toLowerCase());
  return next;
}

export function isSvgMimeOrUrl(src: string): boolean {
  const trimmed = src.trim();
  return (
    trimmed.startsWith("data:image/svg+xml") || /\.svg([?#]|$)/i.test(trimmed)
  );
}

export function detectImageFormatFromBytes(
  bytes: Uint8Array,
  mimeHint?: string,
): "png" | "jpeg" | "webp" | "svg" | null {
  const mime = (mimeHint ?? "").split(";")[0].trim().toLowerCase();
  if (mime === "image/svg+xml") return "svg";
  if (mime === "image/png") return "png";
  if (mime === "image/jpeg" || mime === "image/jpg") return "jpeg";
  if (mime === "image/webp") return "webp";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "webp";
  }
  const head = new TextDecoder().decode(bytes.subarray(0, 512)).trimStart();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) {
    return "svg";
  }
  return null;
}

export type DirectAssetKind =
  | { kind: "inline-svg"; svg: string; width: number; height: number }
  | { kind: "svg-url"; src: string; width: number; height: number }
  | {
      kind: "image";
      src: string;
      imgEl: HTMLImageElement;
      objectFit: string;
      width: number;
      height: number;
    }
  | { kind: "dom" };

function hasVisualDecoration(el: Element, win: Window): boolean {
  const cs = win.getComputedStyle(el);
  const bg = cs.backgroundColor;
  const hasBgColor =
    Boolean(bg) && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)";
  const hasBgImage = Boolean(cs.backgroundImage) && cs.backgroundImage !== "none";
  const hasBorder =
    parseFloat(cs.borderTopWidth) > 0 ||
    parseFloat(cs.borderRightWidth) > 0 ||
    parseFloat(cs.borderBottomWidth) > 0 ||
    parseFloat(cs.borderLeftWidth) > 0;
  const hasRadius =
    parseFloat(cs.borderTopLeftRadius) > 0 ||
    parseFloat(cs.borderTopRightRadius) > 0 ||
    parseFloat(cs.borderBottomRightRadius) > 0 ||
    parseFloat(cs.borderBottomLeftRadius) > 0 ||
    parseFloat(cs.borderRadius || "0") > 0;
  const hasShadow = Boolean(cs.boxShadow) && cs.boxShadow !== "none";
  const hasFilter =
    (Boolean(cs.filter) && cs.filter !== "none") ||
    (Boolean(cs.backdropFilter) && cs.backdropFilter !== "none");
  const hasOpacity = parseFloat(cs.opacity || "1") < 0.999;
  const hasTransform = Boolean(cs.transform) && cs.transform !== "none";
  const hasClip = Boolean(cs.clipPath) && cs.clipPath !== "none";
  return (
    hasBgColor ||
    hasBgImage ||
    hasBorder ||
    hasRadius ||
    hasShadow ||
    hasFilter ||
    hasOpacity ||
    hasTransform ||
    hasClip
  );
}

function serializeInlineSvg(svgEl: SVGElement, win: Window): string {
  const clone = svgEl.cloneNode(true) as SVGElement;
  const rootStyle = win.getComputedStyle(svgEl);
  if (!clone.getAttribute("xmlns")) {
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  }
  const rect = svgEl.getBoundingClientRect();
  if (!clone.getAttribute("width") && rect.width > 0) {
    clone.setAttribute("width", String(Math.round(rect.width)));
  }
  if (!clone.getAttribute("height") && rect.height > 0) {
    clone.setAttribute("height", String(Math.round(rect.height)));
  }
  const resolveColors = (orig: Element, copy: Element) => {
    const cs = win.getComputedStyle(orig);
    for (const attr of ["fill", "stroke"]) {
      if (copy.getAttribute(attr) === "currentColor") {
        copy.setAttribute(attr, cs.color || rootStyle.color || "#000000");
      }
    }
    if (
      !copy.getAttribute("fill") &&
      orig.tagName.toLowerCase() === "svg" &&
      rootStyle.color
    ) {
      copy.setAttribute("color", rootStyle.color);
    }
    const len = Math.min(orig.children.length, copy.children.length);
    for (let i = 0; i < len; i += 1) {
      resolveColors(orig.children[i], copy.children[i]);
    }
  };
  resolveColors(svgEl, clone);
  return clone.outerHTML;
}

export function classifyDirectAsset(
  el: Element,
  win: Window,
  hintSvgSource?: string,
): DirectAssetKind {
  const rect = el.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));

  if (hintSvgSource && isSvgMimeOrUrl(hintSvgSource)) {
    return { kind: "svg-url", src: hintSvgSource, width, height };
  }

  const tag = el.tagName.toLowerCase();
  if (tag === "svg") {
    return {
      kind: "inline-svg",
      svg: serializeInlineSvg(el as SVGElement, win),
      width,
      height,
    };
  }

  if (tag === "img") {
    const imgEl = el as HTMLImageElement;
    const src = imgEl.currentSrc || imgEl.getAttribute("src") || "";
    if (!src) {
      return { kind: "dom" };
    }
    if (isSvgMimeOrUrl(src)) {
      return { kind: "svg-url", src, width, height };
    }
    if (!hasVisualDecoration(imgEl, win)) {
      const objectFit = win.getComputedStyle(imgEl).objectFit || "fill";
      return { kind: "image", src, imgEl, objectFit, width, height };
    }
    return { kind: "dom" };
  }

  // Clean single-child wrappers (common in Plasmic / Figma imports).
  if ((el.textContent ?? "").trim() === "" && !hasVisualDecoration(el, win)) {
    const svgs = el.querySelectorAll("svg");
    const imgs = el.querySelectorAll("img");
    if (svgs.length === 1 && imgs.length === 0) {
      const svg = svgs[0];
      const sr = svg.getBoundingClientRect();
      return {
        kind: "inline-svg",
        svg: serializeInlineSvg(svg, win),
        width: Math.max(1, Math.round(sr.width || width)),
        height: Math.max(1, Math.round(sr.height || height)),
      };
    }
    if (imgs.length === 1 && svgs.length === 0) {
      const imgEl = imgs[0];
      const src = imgEl.currentSrc || imgEl.getAttribute("src") || "";
      if (src) {
        if (isSvgMimeOrUrl(src)) {
          return { kind: "svg-url", src, width, height };
        }
        if (!hasVisualDecoration(imgEl, win)) {
          const objectFit = win.getComputedStyle(imgEl).objectFit || "fill";
          return { kind: "image", src, imgEl, objectFit, width, height };
        }
      }
    }
  }

  return { kind: "dom" };
}

function resolveScale(
  constraint: LayerExportItem["constraint"],
  baseW: number,
  baseH: number,
): number {
  if (!constraint) return 1;
  const val = Number(constraint.value);
  if (!Number.isFinite(val) || val <= 0) return 1;
  if (constraint.type === "width") return baseW > 0 ? val / baseW : 1;
  if (constraint.type === "height") return baseH > 0 ? val / baseH : 1;
  return Math.min(16, Math.max(0.1, val));
}

function parseDataUri(src: string): { bytes: Uint8Array; mime: string } {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/is.exec(src);
  if (!match) {
    throw new Error("Invalid data URI");
  }
  const mime = (match[1] ?? "application/octet-stream").trim().toLowerCase();
  if (match[2]) {
    const bin = atob(match[3]);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return { bytes: out, mime };
  }
  return { bytes: new TextEncoder().encode(decodeURIComponent(match[3])), mime };
}

async function fetchAssetBytes(
  src: string,
  baseUrl: string | undefined,
  signal?: AbortSignal,
): Promise<{ bytes: Uint8Array; mime: string }> {
  if (src.startsWith("data:")) {
    return parseDataUri(src);
  }
  const resolved = baseUrl ? new URL(src, baseUrl).href : src;
  const res = await fetch(resolved, { signal, mode: "cors", credentials: "omit" });
  if (!res.ok) {
    throw new Error(`Asset fetch failed (HTTP ${res.status})`);
  }
  const buf = await res.arrayBuffer();
  return {
    bytes: new Uint8Array(buf),
    mime: (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase(),
  };
}

function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Failed to decode image asset"));
    };
    img.src = url;
  });
}

async function canvasToFormatBytes(
  canvas: HTMLCanvasElement,
  format: "png" | "jpeg" | "webp",
  quality: number,
): Promise<{ bytes: Uint8Array; mime: string }> {
  const mime =
    format === "jpeg"
      ? "image/jpeg"
      : format === "webp"
        ? "image/webp"
        : "image/png";
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error(`Failed to encode ${format}`))),
      mime,
      format === "png" ? undefined : Math.min(1, Math.max(0.01, quality / 100)),
    );
  });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mime };
}

function drawFittedImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  outW: number,
  outH: number,
  objectFit: string,
) {
  const nw = img.naturalWidth || outW;
  const nh = img.naturalHeight || outH;
  if (objectFit === "contain" || objectFit === "scale-down") {
    const ratio = Math.min(outW / nw, outH / nh, objectFit === "scale-down" ? 1 : Infinity);
    const dw = nw * ratio;
    const dh = nh * ratio;
    ctx.drawImage(img, (outW - dw) / 2, (outH - dh) / 2, dw, dh);
    return;
  }
  if (objectFit === "cover") {
    const ratio = Math.max(outW / nw, outH / nh);
    const sw = outW / ratio;
    const sh = outH / ratio;
    ctx.drawImage(img, (nw - sw) / 2, (nh - sh) / 2, sw, sh, 0, 0, outW, outH);
    return;
  }
  ctx.drawImage(img, 0, 0, outW, outH);
}

async function wrapRasterInPdf(
  bytes: Uint8Array,
  format: "png" | "jpeg",
  pageWpx: number,
  pageHpx: number,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const embedded =
    format === "jpeg" ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
  const pageWpt = (pageWpx * 72) / 96;
  const pageHpt = (pageHpx * 72) / 96;
  const page = doc.addPage([pageWpt, pageHpt]);
  page.drawImage(embedded, { x: 0, y: 0, width: pageWpt, height: pageHpt });
  return await doc.save();
}

async function mergePdfs(buffers: Uint8Array[]): Promise<Uint8Array> {
  const merged = await PDFDocument.create();
  for (const buf of buffers) {
    const src = await PDFDocument.load(buf);
    const pages = await merged.copyPages(src, src.getPageIndices());
    for (const p of pages) {
      merged.addPage(p);
    }
  }
  return await merged.save();
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

function triggerDownload(bytes: Uint8Array, mime: string, filename: string) {
  const blob = new Blob([bytes as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function resolveElementForItem(
  studioCtx: StudioCtx,
  item: LayerExportItem,
): { el: Element; win: Window; baseUrl?: string } | null {
  const vc = studioCtx.viewCtxs.find(
    (v) => !v.isDisposed && v.arenaFrame().uuid === item.frameUuid,
  );
  if (!vc) {
    return null;
  }
  const doc = vc.canvasCtx.doc();
  const win = doc.defaultView;
  if (!win) {
    return null;
  }
  if (!item.elementUuid) {
    const root = doc.body?.firstElementChild ?? doc.body;
    return root ? { el: root, win, baseUrl: doc.baseURI } : null;
  }
  const all = doc.querySelectorAll("[data-plasmic-valkey]");
  for (let i = 0; i < all.length; i += 1) {
    const node = all[i];
    const key = node.getAttribute("data-plasmic-valkey") || "";
    if (key.split(".").at(-1) === item.elementUuid) {
      return { el: node, win, baseUrl: doc.baseURI };
    }
  }
  return null;
}

function sanitizeSvgId(name: string): string {
  const cleaned = String(name || "")
    .trim()
    .replace(/[^\w\-:.]+/g, "_")
    .replace(/^[^A-Za-z_]+/, "");
  return cleaned || "export";
}

function escapeXmlAttr(value: string): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function applySvgIdAttribute(
  svgText: string,
  opts: { includeId?: boolean; layerName?: string } = {},
): string {
  if (!svgText) {
    return svgText;
  }
  if (opts.includeId) {
    const safeId = escapeXmlAttr(sanitizeSvgId(opts.layerName ?? ""));
    return svgText.replace(/<svg\b([^>]*)>/i, (match, attrs: string) => {
      if (/\bid\s*=/i.test(attrs)) {
        return match;
      }
      return `<svg id="${safeId}"${attrs}>`;
    });
  }
  const referenced = new Set<string>();
  const refRe =
    /(?:url\(\s*['"]?#([^'")\s]+)['"]?\s*\)|(?:xlink:)?href\s*=\s*['"]#([^'"]+)['"])/gi;
  let m: RegExpExecArray | null;
  while ((m = refRe.exec(svgText))) {
    referenced.add(m[1] || m[2]);
  }
  return svgText.replace(
    /\s+id\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
    (match, dq: string | undefined, sq: string | undefined) => {
      const idVal = dq !== undefined ? dq : (sq ?? "");
      return referenced.has(idVal) ? match : "";
    },
  );
}

function get2dContext(
  canvas: HTMLCanvasElement,
  colorProfile?: LayerExportItem["colorProfile"],
): CanvasRenderingContext2D | null {
  if (colorProfile === "display-p3") {
    try {
      const p3 = canvas.getContext("2d", {
        colorSpace: "display-p3",
      } as CanvasRenderingContext2DSettings);
      if (p3) {
        return p3;
      }
    } catch {
      // Fallback to default sRGB canvas context.
    }
  }
  return canvas.getContext("2d");
}

function mimeForFormat(format: ExportFormat): string {
  switch (format) {
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "pdf":
      return "application/pdf";
    case "svg":
      return "image/svg+xml";
    default:
      return "image/png";
  }
}

async function renderSingleWebItem(
  studioCtx: StudioCtx,
  item: LayerExportItem,
  opts: { isPreview: boolean; signal?: AbortSignal },
): Promise<{ bytes: Uint8Array; mime: string; format: ExportFormat }> {
  const found = resolveElementForItem(studioCtx, item);
  if (!found) {
    throw new Error("Target layer is not currently mounted on the canvas.");
  }
  const { el, win, baseUrl } = found;
  const rect = el.getBoundingClientRect();
  const baseW = Math.max(1, Math.round(rect.width || item.baseWidth || 100));
  const baseH = Math.max(1, Math.round(rect.height || item.baseHeight || 100));
  const effectiveFormat: ExportFormat = opts.isPreview
    ? item.format === "svg"
      ? "svg"
      : item.format === "jpeg"
        ? "jpeg"
        : "png"
    : item.format;

  const rawScale = resolveScale(item.constraint, baseW, baseH);
  const scale =
    opts.isPreview && effectiveFormat !== "svg"
      ? Math.min(1, MAX_PREVIEW_EDGE / Math.max(baseW, baseH))
      : effectiveFormat === "pdf"
        ? Math.max(2, rawScale)
        : rawScale;
  const outW = Math.max(1, Math.round(baseW * scale));
  const outH = Math.max(1, Math.round(baseH * scale));
  if (
    effectiveFormat !== "svg" &&
    (outW > MAX_EXPORT_SIDE ||
      outH > MAX_EXPORT_SIDE ||
      outW * outH > MAX_EXPORT_PIXELS)
  ) {
    throw new Error(
      `Output size ${outW}×${outH} exceeds export limit (${MAX_EXPORT_SIDE}px / 40MP)`,
    );
  }

  const asset = classifyDirectAsset(el, win, item.svgSource);
  const bg =
    effectiveFormat === "jpeg"
      ? item.backgroundColor || "#ffffff"
      : item.backgroundColor || null;
  const needsColorProfile = item.colorProfile === "display-p3" || item.colorProfile === "srgb";
  const isBasicResample = item.imageResampling === "basic";
  const svgIdOpts = {
    includeId: Boolean(item.svgIdAttribute),
    layerName: item.name,
  };
  const pdfQuality = item.quality ?? 75;

  // --- FAST PATH 1: Pure SVG (lossless passthrough for SVG, crisp vector rasterize for PNG/JPG/WEBP/PDF) ---
  if (asset.kind === "inline-svg" || asset.kind === "svg-url") {
    const rawSvgBytes =
      asset.kind === "inline-svg"
        ? new TextEncoder().encode(asset.svg)
        : (await fetchAssetBytes(asset.src, baseUrl, opts.signal)).bytes;
    if (effectiveFormat === "svg") {
      const processed = applySvgIdAttribute(
        new TextDecoder().decode(rawSvgBytes),
        svgIdOpts,
      );
      return {
        bytes: new TextEncoder().encode(processed),
        mime: "image/svg+xml",
        format: "svg",
      };
    }
    const img = await loadImageFromBlob(
      new Blob([rawSvgBytes as BlobPart], { type: "image/svg+xml" }),
    );
    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = get2dContext(canvas, item.colorProfile);
    if (!ctx) throw new Error("Canvas 2D context unavailable");
    ctx.imageSmoothingEnabled = !isBasicResample;
    if (!isBasicResample) {
      ctx.imageSmoothingQuality = "high";
    }
    if (bg) {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, outW, outH);
    }
    ctx.drawImage(img, 0, 0, outW, outH);
    if (effectiveFormat === "pdf") {
      const pdfFmt = pdfQuality < 85 ? "jpeg" : "png";
      if (pdfFmt === "jpeg" && !bg) {
        ctx.globalCompositeOperation = "destination-over";
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, outW, outH);
        ctx.globalCompositeOperation = "source-over";
      }
      const encoded = await canvasToFormatBytes(canvas, pdfFmt, pdfQuality);
      return {
        bytes: await wrapRasterInPdf(encoded.bytes, pdfFmt, baseW, baseH),
        mime: "application/pdf",
        format: "pdf",
      };
    }
    const encoded = await canvasToFormatBytes(
      canvas,
      effectiveFormat,
      item.quality ?? 90,
    );
    return { ...encoded, format: effectiveFormat };
  }

  // --- FAST PATH 2: Pure Image (raw binary passthrough when exact match, direct high-quality canvas draw otherwise) ---
  if (asset.kind === "image") {
    try {
      const fetched = await fetchAssetBytes(asset.src, baseUrl, opts.signal);
      const nativeFormat = detectImageFormatFromBytes(
        fetched.bytes,
        fetched.mime,
      );
      if (nativeFormat === "svg" && effectiveFormat === "svg") {
        const processed = applySvgIdAttribute(
          new TextDecoder().decode(fetched.bytes),
          svgIdOpts,
        );
        return {
          bytes: new TextEncoder().encode(processed),
          mime: "image/svg+xml",
          format: "svg",
        };
      }
      const noExtraBackground = !bg;
      const noBleed = !item.includeBoundingBox;
      const naturalW = asset.imgEl.naturalWidth;
      const naturalH = asset.imgEl.naturalHeight;
      const matchesNativeSize =
        (outW === naturalW && outH === naturalH) ||
        (Math.abs(rawScale - 1) < 0.001 && asset.objectFit !== "cover");

      if (
        !opts.isPreview &&
        !needsColorProfile &&
        !isBasicResample &&
        nativeFormat === effectiveFormat &&
        noExtraBackground &&
        noBleed &&
        matchesNativeSize &&
        (nativeFormat === "png" ||
          nativeFormat === "jpeg" ||
          nativeFormat === "webp")
      ) {
        return {
          bytes: fetched.bytes,
          mime: mimeForFormat(nativeFormat),
          format: nativeFormat,
        };
      }
      if (
        effectiveFormat === "pdf" &&
        !needsColorProfile &&
        !isBasicResample &&
        pdfQuality >= 85 &&
        noExtraBackground &&
        noBleed &&
        (nativeFormat === "png" || nativeFormat === "jpeg")
      ) {
        return {
          bytes: await wrapRasterInPdf(
            fetched.bytes,
            nativeFormat,
            baseW,
            baseH,
          ),
          mime: "application/pdf",
          format: "pdf",
        };
      }
      if (
        effectiveFormat === "png" ||
        effectiveFormat === "jpeg" ||
        effectiveFormat === "webp" ||
        effectiveFormat === "pdf"
      ) {
        const img = await loadImageFromBlob(
          new Blob([fetched.bytes as BlobPart], {
            type: fetched.mime || mimeForFormat(nativeFormat ?? "png"),
          }),
        );
        const canvas = document.createElement("canvas");
        canvas.width = outW;
        canvas.height = outH;
        const ctx = get2dContext(canvas, item.colorProfile);
        if (!ctx) throw new Error("Canvas 2D context unavailable");
        ctx.imageSmoothingEnabled = !isBasicResample;
        if (!isBasicResample) {
          ctx.imageSmoothingQuality = "high";
        }
        if (bg) {
          ctx.fillStyle = bg;
          ctx.fillRect(0, 0, outW, outH);
        }
        drawFittedImage(ctx, img, outW, outH, asset.objectFit);
        if (effectiveFormat === "pdf") {
          const pdfFmt = pdfQuality < 85 || (bg && !bg.includes("rgba")) ? "jpeg" : "png";
          if (pdfFmt === "jpeg" && !bg) {
            ctx.globalCompositeOperation = "destination-over";
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, outW, outH);
            ctx.globalCompositeOperation = "source-over";
          }
          const encoded = await canvasToFormatBytes(canvas, pdfFmt, pdfQuality);
          return {
            bytes: await wrapRasterInPdf(encoded.bytes, pdfFmt, baseW, baseH),
            mime: "application/pdf",
            format: "pdf",
          };
        }
        const encoded = await canvasToFormatBytes(
          canvas,
          effectiveFormat,
          item.quality ?? 90,
        );
        return { ...encoded, format: effectiveFormat };
      }
    } catch {
      // Fall through to DOM renderer if CORS prevents raw fetch.
    }
  }

  // --- COMPOSITE DOM PATH (modern-screenshot <foreignObject> -> canvas) ---
  const node = el as HTMLElement;
  const screenshotOpts = {
    scale,
    backgroundColor: bg,
    quality: Math.min(1, Math.max(0.01, (item.quality ?? 90) / 100)),
    ...(isBasicResample
      ? { style: { imageRendering: "pixelated" } }
      : {}),
  };

  if (effectiveFormat === "svg") {
    const svgDataUrl = await domToSvg(node, {
      scale: 1,
      backgroundColor: bg,
    });
    const parsed = parseDataUri(svgDataUrl);
    const processed = applySvgIdAttribute(
      new TextDecoder().decode(parsed.bytes),
      svgIdOpts,
    );
    return {
      bytes: new TextEncoder().encode(processed),
      mime: "image/svg+xml",
      format: "svg",
    };
  }

  const canvas = await domToCanvas(node, screenshotOpts);
  if (effectiveFormat === "pdf") {
    const pdfFmt = pdfQuality < 85 ? "jpeg" : "png";
    if (pdfFmt === "jpeg" && !bg) {
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.globalCompositeOperation = "destination-over";
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.globalCompositeOperation = "source-over";
      }
    }
    const encoded = await canvasToFormatBytes(canvas, pdfFmt, pdfQuality);
    return {
      bytes: await wrapRasterInPdf(encoded.bytes, pdfFmt, baseW, baseH),
      mime: "application/pdf",
      format: "pdf",
    };
  }
  const encoded = await canvasToFormatBytes(
    canvas,
    effectiveFormat,
    item.quality ?? 90,
  );
  return { ...encoded, format: effectiveFormat };
}

export async function runWebExportLayers(
  studioCtx: StudioCtx,
  payload: LayerExportPayload,
): Promise<LayerExportResult> {
  const { items, mode = "save", zip = false, mergePdf = false, defaultName = "Export", requestId } = payload;
  if (!items.length) {
    return { canceled: false, exported: [], failed: [] };
  }

  const controller = new AbortController();
  if (requestId) {
    activeControllers.set(requestId, controller);
  }

  try {
    if (mode === "preview") {
      try {
        const rendered = await renderSingleWebItem(studioCtx, items[0], {
          isPreview: true,
          signal: controller.signal,
        });
        return {
          ok: true,
          dataUrl: bytesToDataUrl(rendered.bytes, rendered.mime),
        };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }

    if (mode === "clipboard") {
      const rendered = await renderSingleWebItem(
        studioCtx,
        { ...items[0], format: "png" },
        { isPreview: false, signal: controller.signal },
      );
      if (
        typeof navigator === "undefined" ||
        !navigator.clipboard?.write ||
        typeof ClipboardItem === "undefined"
      ) {
        throw new Error("Clipboard image write is not supported in this browser.");
      }
      await navigator.clipboard.write([
        new ClipboardItem({
          "image/png": new Blob([rendered.bytes as BlobPart], {
            type: "image/png",
          }),
        }),
      ]);
      return {
        canceled: false,
        exported: [
          {
            id: items[0].id,
            relativePath: items[0].relativePath,
            bytes: rendered.bytes.length,
          },
        ],
        failed: [],
      };
    }

    const succeeded: Array<{
      item: LayerExportItem;
      bytes: Uint8Array;
      mime: string;
      format: ExportFormat;
    }> = [];
    const failed: LayerExportFailure[] = [];

    for (let i = 0; i < items.length; i += 1) {
      if (controller.signal.aborted) {
        return { canceled: true, exported: [], failed };
      }
      const item = items[i];
      try {
        const rendered = await renderSingleWebItem(studioCtx, item, {
          isPreview: false,
          signal: controller.signal,
        });
        succeeded.push({ item, ...rendered });
      } catch (error) {
        if (controller.signal.aborted) {
          return { canceled: true, exported: [], failed };
        }
        failed.push({
          id: item.id,
          name: item.name,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        if (requestId) {
          emitProgress({ requestId, completed: i + 1, total: items.length });
        }
      }
    }

    if (!succeeded.length) {
      return { canceled: false, exported: [], failed };
    }

    const usedPaths = new Set<string>();

    if (mergePdf && succeeded.length > 1 && succeeded.every((s) => s.format === "pdf")) {
      const merged = await mergePdfs(succeeded.map((s) => s.bytes));
      const filename = sanitizeRelativeExportPath(defaultName || "Exports", "pdf");
      triggerDownload(merged, "application/pdf", filename);
      return {
        canceled: false,
        exported: [
          {
            id: "merged-pdf",
            relativePath: filename,
            bytes: merged.length,
          },
        ],
        failed,
      };
    }

    if (zip || succeeded.length > 1) {
      const zipEntries: Record<string, Uint8Array> = {};
      const exported = succeeded.map((entry) => {
        const rel = dedupePath(
          sanitizeRelativeExportPath(entry.item.relativePath || entry.item.name, entry.format),
          usedPaths,
        );
        zipEntries[rel] = entry.bytes;
        return {
          id: entry.item.id,
          relativePath: rel,
          bytes: entry.bytes.length,
        };
      });
      const archive = zipSync(zipEntries, { level: 6 });
      const baseName = (defaultName || "Exports").replace(/\.zip$/i, "").replace(/[<>:"/\\|?*]+/g, "-");
      triggerDownload(archive, "application/zip", `${baseName}.zip`);
      return { canceled: false, exported, failed };
    }

    const single = succeeded[0];
    const rel = dedupePath(
      sanitizeRelativeExportPath(single.item.relativePath || single.item.name, single.format),
      usedPaths,
    );
    const filename = rel.split("/").pop() || rel;
    triggerDownload(single.bytes, single.mime, filename);
    return {
      canceled: false,
      exported: [
        {
          id: single.item.id,
          relativePath: rel,
          bytes: single.bytes.length,
        },
      ],
      failed,
    };
  } finally {
    if (requestId) {
      activeControllers.delete(requestId);
    }
  }
}
