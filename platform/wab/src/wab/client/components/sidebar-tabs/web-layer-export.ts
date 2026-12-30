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
import { domToCanvas } from "modern-screenshot";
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

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function transcodeWebpToPngBrowser(
  bytes: Uint8Array,
  win: Window,
): Promise<Uint8Array | null> {
  try {
    const doc = win.document;
    const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: "image/webp" });
    const url = URL.createObjectURL(blob);
    try {
      const img = new (win as unknown as { Image: typeof Image }).Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("webp decode failed"));
        img.src = url;
      });
      const canvas = doc.createElement("canvas");
      canvas.width = img.naturalWidth || 1;
      canvas.height = img.naturalHeight || 1;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0);
      const pngBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png"),
      );
      if (!pngBlob) return null;
      return new Uint8Array(await pngBlob.arrayBuffer());
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}

export async function inlineAndDedupeSvgImages(
  svgText: string,
  opts: {
    baseUrl?: string;
    signal?: AbortSignal;
    win?: Window;
    fetchAsset?: (
      src: string,
      baseUrl?: string,
      signal?: AbortSignal,
    ) => Promise<{ bytes: Uint8Array; mime: string }>;
  } = {},
): Promise<string> {
  const fetcher = opts.fetchAsset ?? fetchAssetBytes;
  const win = opts.win ?? (typeof window !== "undefined" ? window : undefined);
  const matches = [
    ...svgText.matchAll(/(<image\b[^>]*\bhref=")(https?:\/\/[^"]+)(")/g),
  ];
  let replaced = svgText;
  if (matches.length) {
    const uniqueUrls = [...new Set(matches.map((m) => m[2]))];
    const resolved = new Map<string, string>();
    await Promise.all(
      uniqueUrls.map(async (rawUrl) => {
        const decodedUrl = rawUrl
          .replace(/&amp;/g, "&")
          .replace(/&quot;/g, '"')
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">");
        try {
          const asset = await fetcher(decodedUrl, opts.baseUrl, opts.signal);
          if (!asset?.bytes?.length) return;
          let bytes = asset.bytes;
          let mime =
            asset.mime ||
            (decodedUrl.toLowerCase().includes(".svg")
              ? "image/svg+xml"
              : "image/png");
          if ((mime === "image/webp" || /^webp$/i.test(mime)) && win) {
            const png = await transcodeWebpToPngBrowser(bytes, win);
            if (png) {
              bytes = png;
              mime = "image/png";
            }
          }
          resolved.set(rawUrl, `data:${mime};base64,${uint8ToBase64(bytes)}`);
        } catch {
          // Keep original URL if CORS or network blocks fetching.
        }
      }),
    );
    if (resolved.size) {
      replaced = svgText.replace(
        /(<image\b[^>]*\bhref=")(https?:\/\/[^"]+)(")/g,
        (full, pre, url, post) =>
          resolved.has(url) ? `${pre}${resolved.get(url)}${post}` : full,
      );
    }
  }
  const counts = new Map<string, number>();
  for (const m of replaced.matchAll(
    /<image\b[^>]*\bhref="(data:[^"]{256,})"/g,
  )) {
    counts.set(m[1], (counts.get(m[1]) || 0) + 1);
  }
  const shared = new Map<string, string>();
  const defs: string[] = [];
  let idx = 0;
  for (const [uri, count] of counts.entries()) {
    if (count > 1) {
      const id = `domimg_${idx++}`;
      shared.set(uri, id);
      defs.push(
        `<image id="${id}" href="${uri}" width="1" height="1" preserveAspectRatio="none"/>`,
      );
    }
  }
  if (!shared.size) return replaced;
  const body = replaced.replace(
    /<image\b([^>]*)\bhref="(data:[^"]{256,})"([^>]*)\/>/g,
    (full, pre, uri, post) => {
      const id = shared.get(uri);
      if (!id) return full;
      const attrs = `${pre} ${post}`.replace(
        /\s*preserveAspectRatio="[^"]*"/g,
        "",
      );
      const xm = attrs.match(/\bx="([^"]+)"/);
      const ym = attrs.match(/\by="([^"]+)"/);
      const wm = attrs.match(/\bwidth="([^"]+)"/);
      const hm = attrs.match(/\bheight="([^"]+)"/);
      const tx = xm ? Number(xm[1]) : 0;
      const ty = ym ? Number(ym[1]) : 0;
      const tw = wm ? Number(wm[1]) : 1;
      const th = hm ? Number(hm[1]) : 1;
      return `<use href="#${id}" transform="translate(${tx} ${ty}) scale(${tw} ${th})"/>`;
    },
  );
  return body.includes("<defs>")
    ? body.replace("<defs>", `<defs>${defs.join("")}`)
    : body.replace(/^(<svg\b[^>]*>)/, `$1<defs>${defs.join("")}</defs>`);
}

export function serializeDomElementToSvg(
  target: HTMLElement,
  opts: { backgroundColor?: string | null; win?: Window } = {},
): { svg: string; width: number; height: number } {
  const win = opts.win ?? target.ownerDocument.defaultView ?? window;
  const doc = target.ownerDocument;
  const esc = (s: unknown) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const parseRgba = (color: string | null | undefined) => {
    const raw = String(color || "").trim();
    if (!raw || raw === "transparent") return { hex: "#000000", a: 0 };
    const hexMatch = raw.match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
    if (hexMatch) {
      let h = hexMatch[1];
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      const hex = `#${h.slice(0, 6).toLowerCase()}`;
      const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
      return { hex, a };
    }
    const m = raw.match(
      /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/i,
    );
    if (!m) return null;
    const r = Math.max(0, Math.min(255, Math.round(Number(m[1]))));
    const g = Math.max(0, Math.min(255, Math.round(Number(m[2]))));
    const b = Math.max(0, Math.min(255, Math.round(Number(m[3]))));
    const a = m[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(m[4])));
    const hex =
      "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
    return { hex, a };
  };
  const splitTopLevel = (input: string): string[] => {
    const items: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < input.length; i += 1) {
      const ch = input[i];
      if (ch === "(") depth += 1;
      else if (ch === ")") depth = Math.max(0, depth - 1);
      else if (ch === "," && depth === 0) {
        items.push(input.slice(start, i).trim());
        start = i + 1;
      }
    }
    const tail = input.slice(start).trim();
    if (tail) items.push(tail);
    return items;
  };
  const parseLinearGradient = (bgImage: string) => {
    const idx = bgImage.indexOf("linear-gradient(");
    if (idx < 0) return null;
    let depth = 0;
    let end = -1;
    for (let i = idx + "linear-gradient(".length - 1; i < bgImage.length; i += 1) {
      if (bgImage[i] === "(") depth += 1;
      else if (bgImage[i] === ")") {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) return null;
    const args = splitTopLevel(
      bgImage.slice(idx + "linear-gradient(".length, end),
    );
    if (args.length < 2) return null;
    let deg = 180;
    let stopStart = 0;
    const first = args[0].toLowerCase();
    const degMatch = first.match(/^(-?[\d.]+)deg$/);
    if (degMatch) {
      deg = parseFloat(degMatch[1]);
      stopStart = 1;
    } else if (first.startsWith("to ")) {
      const dirs: Record<string, number> = {
        top: 0,
        right: 90,
        bottom: 180,
        left: 270,
        "top right": 45,
        "right top": 45,
        "bottom right": 135,
        "right bottom": 135,
        "bottom left": 225,
        "left bottom": 225,
        "top left": 315,
        "left top": 315,
      };
      const dir = first.slice(3).trim();
      if (dir in dirs) deg = dirs[dir];
      stopStart = 1;
    }
    const rawStops = args.slice(stopStart);
    if (rawStops.length < 2) return null;
    const stops = rawStops
      .map((entry, idx2) => {
        const m = entry.match(
          /^(rgba?\([^)]+\)|#[0-9a-f]+|transparent)(?:\s+(-?[\d.]+)%)?$/i,
        );
        if (!m) return null;
        const col = parseRgba(m[1]);
        if (!col) return null;
        const offset =
          m[2] !== undefined
            ? Math.max(0, Math.min(100, parseFloat(m[2])))
            : rawStops.length === 1
              ? 0
              : (idx2 / (rawStops.length - 1)) * 100;
        return { offset: +offset.toFixed(2), hex: col.hex, a: col.a };
      })
      .filter((s): s is { offset: number; hex: string; a: number } => Boolean(s));
    if (stops.length < 2) return null;
    const rad = ((deg - 90) * Math.PI) / 180;
    return {
      x1: +(50 - Math.cos(rad) * 50).toFixed(2),
      y1: +(50 - Math.sin(rad) * 50).toFixed(2),
      x2: +(50 + Math.cos(rad) * 50).toFixed(2),
      y2: +(50 + Math.sin(rad) * 50).toFixed(2),
      stops,
    };
  };
  const extractBackgroundUrl = (bgImage: string): string | null => {
    const m = bgImage.match(/url\(\s*["']?([^"')]+)["']?\s*\)/i);
    return m ? m[1] : null;
  };
  const collectTextLines = (
    node: Node,
    rootRect: DOMRect,
    fontSize: number,
  ): Array<{ text: string; x: number; y: number }> => {
    const text = node.nodeValue || "";
    const range = doc.createRange();
    range.selectNodeContents(node);
    const fullRects = [...range.getClientRects()].filter(
      (r) => r.width > 0 || r.height > 0,
    );
    if (!fullRects.length) return [];
    const hasNewline = text.includes("\n");
    const multiRect =
      fullRects.length > 1 &&
      fullRects.some((r) => Math.abs(r.top - fullRects[0].top) > fontSize * 0.4);
    if (!hasNewline && !multiRect) {
      const trimmed = text.replace(/\s+/g, " ");
      if (!trimmed.trim()) return [];
      const first = fullRects[0];
      return [
        {
          text: trimmed,
          x: +(first.left - rootRect.left).toFixed(2),
          y: +(first.top - rootRect.top + fontSize * 0.85).toFixed(2),
        },
      ];
    }
    const lines: Array<{ text: string; x: number; y: number; top: number }> = [];
    let current: { text: string; x: number; y: number; top: number } | null = null;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === "\n") {
        if (current && current.text.trim()) lines.push(current);
        current = null;
        continue;
      }
      if (ch === "\r") continue;
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const r = [...range.getClientRects()].find(
        (item) => item.width > 0 || item.height > 0,
      );
      if (!r) {
        if (current) current.text += ch;
        continue;
      }
      const lx = +(r.left - rootRect.left).toFixed(2);
      const ly = +(r.top - rootRect.top + fontSize * 0.85).toFixed(2);
      if (!current || Math.abs(r.top - current.top) > fontSize * 0.4) {
        if (current && current.text.trim()) lines.push(current);
        current = { text: ch, x: lx, y: ly, top: r.top };
      } else {
        current.text += ch;
      }
    }
    if (current && current.text.trim()) lines.push(current);
    return lines.map((line) => ({
      text: line.text.trimEnd(),
      x: line.x,
      y: line.y,
    }));
  };

  const rootRect = target.getBoundingClientRect();
  const rootW = Math.max(1, Math.round(rootRect.width || target.scrollWidth || 1));
  const rootH = Math.max(1, Math.round(rootRect.height || target.scrollHeight || 1));
  const defs: string[] = [];
  const parts: string[] = [];
  let clipCounter = 0;
  let gradCounter = 0;

  if (opts.backgroundColor) {
    parts.push(
      `<rect x="0" y="0" width="${rootW}" height="${rootH}" fill="${esc(opts.backgroundColor)}"/>`,
    );
  }

  const walk = (node: Node, out: string[]) => {
    if (node.nodeType === 3) {
      const text = node.nodeValue;
      if (!text || !text.trim()) return;
      const parent = node.parentElement;
      if (!parent) return;
      const cs = win.getComputedStyle(parent);
      const col = parseRgba(cs.color) || { hex: "#000000", a: 1 };
      if (col.a <= 0) return;
      const fontSize = parseFloat(cs.fontSize) || 14;
      const lines = collectTextLines(node, rootRect, fontSize);
      if (!lines.length) return;
      const textAttrs = [
        `fill="${col.hex}"`,
        col.a < 1 ? `fill-opacity="${+col.a.toFixed(3)}"` : "",
        cs.fontFamily ? `font-family="${esc(cs.fontFamily)}"` : "",
        `font-size="${+fontSize.toFixed(2)}"`,
        cs.fontWeight && cs.fontWeight !== "400" && cs.fontWeight !== "normal"
          ? `font-weight="${esc(cs.fontWeight)}"`
          : "",
        cs.fontStyle && cs.fontStyle !== "normal"
          ? `font-style="${esc(cs.fontStyle)}"`
          : "",
        cs.letterSpacing &&
        cs.letterSpacing !== "normal" &&
        cs.letterSpacing !== "0px"
          ? `letter-spacing="${esc(cs.letterSpacing)}"`
          : "",
      ]
        .filter(Boolean)
        .join(" ");
      if (lines.length === 1) {
        out.push(
          `<text x="${lines[0].x}" y="${lines[0].y}" ${textAttrs}>${esc(lines[0].text)}</text>`,
        );
      } else {
        const tspans = lines
          .map(
            (line) =>
              `<tspan x="${line.x}" y="${line.y}">${esc(line.text)}</tspan>`,
          )
          .join("");
        out.push(`<text ${textAttrs}>${tspans}</text>`);
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === "img" && el.classList?.contains("__wab_img-spacer-svg")) {
      return;
    }
    const cs = win.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return;
    const opacity = parseFloat(cs.opacity);
    if (Number.isFinite(opacity) && opacity <= 0) return;

    let r = el.getBoundingClientRect();
    if (tag === "img" && (r.width <= 0 || r.height <= 0)) {
      const box =
        el.closest("picture")?.getBoundingClientRect() ||
        el.parentElement?.getBoundingClientRect();
      if (box && box.width > 0 && box.height > 0) r = box;
    }
    const x = +(r.left - rootRect.left).toFixed(2);
    const y = +(r.top - rootRect.top).toFixed(2);
    const w = +r.width.toFixed(2);
    const h = +r.height.toFixed(2);
    if (w <= 0 || h <= 0) return;

    const needsOpacity = Number.isFinite(opacity) && opacity < 0.999;
    const rx = parseFloat(cs.borderTopLeftRadius) || 0;
    const clip =
      cs.overflow === "hidden" ||
      cs.overflowX === "hidden" ||
      cs.overflowY === "hidden" ||
      cs.overflow === "clip" ||
      cs.overflowX === "clip" ||
      cs.overflowY === "clip";
    let clipId = "";
    if (clip) {
      clipId = `domclip_${clipCounter++}`;
      defs.push(
        `<clipPath id="${clipId}"><rect x="${x}" y="${y}" width="${w}" height="${h}"${rx > 0 ? ` rx="${+rx.toFixed(2)}"` : ""}/></clipPath>`,
      );
    }

    const groupAttrs = [
      needsOpacity ? `opacity="${+opacity.toFixed(3)}"` : "",
      clipId ? `clip-path="url(#${clipId})"` : "",
    ]
      .filter(Boolean)
      .join(" ");
    const targetOut = groupAttrs ? [] : out;

    if (tag === "svg") {
      const cloned = el.cloneNode(true) as SVGElement;
      cloned.setAttribute("x", String(x));
      cloned.setAttribute("y", String(y));
      cloned.setAttribute("width", String(w));
      cloned.setAttribute("height", String(h));
      targetOut.push(cloned.outerHTML);
    } else if (tag === "img") {
      const imgEl = el as HTMLImageElement;
      const src = imgEl.currentSrc || imgEl.getAttribute("src") || "";
      if (src) {
        const aspect =
          cs.objectFit === "cover"
            ? "xMidYMid slice"
            : cs.objectFit === "fill"
              ? "none"
              : "xMidYMid meet";
        targetOut.push(
          `<image href="${esc(src)}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="${aspect}"/>`,
        );
      }
    } else {
      const bg = parseRgba(cs.backgroundColor);
      const bw = parseFloat(cs.borderTopWidth) || 0;
      const bc = bw > 0 ? parseRgba(cs.borderTopColor) : null;
      const bgImage =
        cs.backgroundImage && cs.backgroundImage !== "none"
          ? cs.backgroundImage
          : "";
      const grad = bgImage ? parseLinearGradient(bgImage) : null;
      const bgUrl = bgImage && !grad ? extractBackgroundUrl(bgImage) : null;
      if ((bg && bg.a > 0) || (bc && bc.a > 0) || grad) {
        let fillAttr = `fill="none"`;
        if (bg && bg.a > 0) {
          fillAttr =
            `fill="${bg.hex}"` +
            (bg.a < 1 ? ` fill-opacity="${+bg.a.toFixed(3)}"` : "");
        }
        if (grad) {
          const gid = `domgrad_${gradCounter++}`;
          const stopsXml = grad.stops
            .map(
              (st) =>
                `<stop offset="${st.offset}%" stop-color="${st.hex}"${st.a < 1 ? ` stop-opacity="${+st.a.toFixed(3)}"` : ""}/>`,
            )
            .join("");
          defs.push(
            `<linearGradient id="${gid}" x1="${grad.x1}%" y1="${grad.y1}%" x2="${grad.x2}%" y2="${grad.y2}%">${stopsXml}</linearGradient>`,
          );
          if (bg && bg.a > 0) {
            targetOut.push(
              `<rect x="${x}" y="${y}" width="${w}" height="${h}"${rx > 0 ? ` rx="${+rx.toFixed(2)}"` : ""} ${fillAttr}/>`,
            );
          }
          fillAttr = `fill="url(#${gid})"`;
        }
        const rectAttrs = [
          `x="${x}"`,
          `y="${y}"`,
          `width="${w}"`,
          `height="${h}"`,
          rx > 0 ? `rx="${+rx.toFixed(2)}"` : "",
          fillAttr,
          bc && bc.a > 0
            ? `stroke="${bc.hex}" stroke-width="${+bw.toFixed(2)}"`
            : "",
          bc && bc.a > 0 && bc.a < 1
            ? `stroke-opacity="${+bc.a.toFixed(3)}"`
            : "",
        ]
          .filter(Boolean)
          .join(" ");
        targetOut.push(`<rect ${rectAttrs}/>`);
      }
      if (bgUrl) {
        const sizeParts = String(cs.backgroundSize || "")
          .trim()
          .split(/\s+/);
        const parseDim = (token: string | undefined, base: number) => {
          if (!token) return null;
          if (token.endsWith("px")) return parseFloat(token);
          if (token.endsWith("%")) return (parseFloat(token) / 100) * base;
          return null;
        };
        const parsePos = (
          token: string | undefined,
          boxSize: number,
          imgSize: number | null,
        ) => {
          const t = String(token || "").trim().toLowerCase();
          if (!t || t === "left" || t === "top") return 0;
          if (t === "center") {
            return imgSize !== null ? (boxSize - imgSize) / 2 : 0;
          }
          if (t === "right" || t === "bottom") {
            return imgSize !== null ? boxSize - imgSize : 0;
          }
          if (t.endsWith("px")) return parseFloat(t);
          if (t.endsWith("%")) {
            return imgSize !== null
              ? (parseFloat(t) / 100) * (boxSize - imgSize)
              : 0;
          }
          return 0;
        };
        const sw = parseDim(sizeParts[0], w);
        const sh = parseDim(sizeParts[1] || sizeParts[0], h);
        if (sw !== null && sh !== null && Number.isFinite(sw) && sw > 0 && Number.isFinite(sh) && sh > 0) {
          const posParts = String(cs.backgroundPosition || "")
            .trim()
            .split(/\s+/);
          const px = parsePos(cs.backgroundPositionX || posParts[0], w, sw);
          const py = parsePos(cs.backgroundPositionY || posParts[1], h, sh);
          const bgClipId = `domclip_${clipCounter++}`;
          defs.push(
            `<clipPath id="${bgClipId}"><rect x="${x}" y="${y}" width="${w}" height="${h}"${rx > 0 ? ` rx="${+rx.toFixed(2)}"` : ""}/></clipPath>`,
          );
          targetOut.push(
            `<g clip-path="url(#${bgClipId})"><image href="${esc(bgUrl)}" x="${+(x + px).toFixed(2)}" y="${+(y + py).toFixed(2)}" width="${+sw.toFixed(2)}" height="${+sh.toFixed(2)}" preserveAspectRatio="none"/></g>`,
          );
        } else {
          const aspect =
            cs.backgroundSize === "cover"
              ? "xMidYMid slice"
              : cs.backgroundSize === "100% 100%"
                ? "none"
                : "xMidYMid meet";
          targetOut.push(
            `<image href="${esc(bgUrl)}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="${aspect}"/>`,
          );
        }
      }
      for (const child of node.childNodes) {
        walk(child, targetOut);
      }
    }

    if (groupAttrs) {
      out.push(`<g ${groupAttrs}>${targetOut.join("")}</g>`);
    }
  };

  walk(target, parts);
  const defsXml = defs.length ? `<defs>${defs.join("")}</defs>` : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${rootW}" height="${rootH}" viewBox="0 0 ${rootW} ${rootH}">${defsXml}${parts.join("")}</svg>`;
  return { svg, width: rootW, height: rootH };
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
    const serialized = serializeDomElementToSvg(node, {
      backgroundColor: bg,
      win,
    });
    const inlined = await inlineAndDedupeSvgImages(serialized.svg, {
      baseUrl,
      signal: opts.signal,
      win,
    });
    const processed = applySvgIdAttribute(inlined, svgIdOpts);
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
