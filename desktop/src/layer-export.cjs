const { BrowserWindow, clipboard, dialog, nativeImage, app } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { canvasFrames, snapshotDocument, readyDocument } = require("./canvas.cjs");
const {
  isExportHtmlProtocolEnabled,
  registerExportHtml,
  deleteExportHtml,
  exportHtmlPath,
} = require("./export-html-store.cjs");
const { createZipBuffer } = require("./zip-writer.cjs");

const MAX_EXPORT_SIDE = 16383;
const MAX_EXPORT_PIXELS = 40_000_000;
const VALID_FORMATS = new Set(["png", "jpeg", "webp", "pdf", "svg"]);

function js(fn, arg) {
  return `(${fn.toString()})(${JSON.stringify(arg)})`;
}

function sanitizeSegment(segment, fallback) {
  const cleaned = String(segment || "")
    .normalize("NFKC")
    .trim()
    .replace(/[<>:"\\|?*\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.\-]+|[.\-]+$/g, "")
    .slice(0, 80);
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return fallback;
  }
  return cleaned;
}

function safeRelativePath(rawRelativePath, format, fallbackName = "Layer") {
  const ext = format === "jpeg" ? ".jpg" : `.${format}`;
  const raw = String(rawRelativePath || "").replace(/\\/g, "/");
  const parts = raw
    .split("/")
    .map((p) => p.trim())
    .filter((p) => p && p !== "." && p !== "..");
  if (!parts.length) {
    return `${sanitizeSegment(fallbackName, "Layer")}${ext}`;
  }
  const safeParts = parts.map((part, idx) => {
    if (idx === parts.length - 1) {
      const lower = part.toLowerCase();
      const withoutExt = lower.endsWith(ext)
        ? part.slice(0, part.length - ext.length)
        : lower.endsWith(".jpeg") && format === "jpeg"
          ? part.slice(0, part.length - 5)
          : part;
      return `${sanitizeSegment(withoutExt, fallbackName)}${ext}`;
    }
    return sanitizeSegment(part, "group");
  });
  return safeParts.join("/");
}

function dedupeRelativePath(relativePath, usedPaths) {
  const key = relativePath.toLowerCase();
  if (!usedPaths.has(key)) {
    usedPaths.add(key);
    return relativePath;
  }
  const slash = relativePath.lastIndexOf("/");
  const dir = slash >= 0 ? relativePath.slice(0, slash + 1) : "";
  const file = slash >= 0 ? relativePath.slice(slash + 1) : relativePath;
  const dot = file.lastIndexOf(".");
  const stem = dot > 0 ? file.slice(0, dot) : file;
  const ext = dot > 0 ? file.slice(dot) : "";
  for (let i = 2; i < 10000; i += 1) {
    const candidate = `${dir}${stem}-${i}${ext}`;
    const cKey = candidate.toLowerCase();
    if (!usedPaths.has(cKey)) {
      usedPaths.add(cKey);
      return candidate;
    }
  }
  const fallback = `${dir}${stem}-${Date.now()}${ext}`;
  usedPaths.add(fallback.toLowerCase());
  return fallback;
}

function resolveInsideRoot(rootDir, relativePath) {
  const resolvedRoot = path.resolve(rootDir);
  const resolved = path.resolve(resolvedRoot, relativePath);
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
    throw new Error("Invalid export output path");
  }
  return resolved;
}

function parseColorRgba(color) {
  if (!color || typeof color !== "string") {
    return null;
  }
  const trimmed = color.trim().toLowerCase();
  if (trimmed === "transparent" || trimmed === "none") {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(trimmed);
  if (hex) {
    let h = hex[1];
    if (h.length === 3 || h.length === 4) {
      h = h.split("").map((ch) => ch + ch).join("");
    }
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
    };
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(trimmed);
  if (rgb) {
    return {
      r: Math.min(255, Math.max(0, Math.round(Number(rgb[1])))),
      g: Math.min(255, Math.max(0, Math.round(Number(rgb[2])))),
      b: Math.min(255, Math.max(0, Math.round(Number(rgb[3])))),
      a: rgb[4] !== undefined ? Math.min(1, Math.max(0, Number(rgb[4]))) : 1,
    };
  }
  return null;
}

function prepareTargetInDocument({
  elementUuid,
  contentsOnly,
  includeBoundingBox,
  backgroundColor,
  imageResampling,
}) {
  const existingStyle = document.getElementById("__plasmic_export_style__");
  if (existingStyle) existingStyle.remove();
  for (const el of document.querySelectorAll("[data-plasmic-export-keep], [data-plasmic-export-ancestor], [data-plasmic-export-target]")) {
    el.removeAttribute("data-plasmic-export-keep");
    el.removeAttribute("data-plasmic-export-ancestor");
    el.removeAttribute("data-plasmic-export-target");
  }
  const matches = elementUuid
    ? [...document.querySelectorAll("[data-plasmic-valkey]")].filter((el) => {
        const key = el.getAttribute("data-plasmic-valkey") || "";
        return key.split(".").at(-1) === elementUuid;
      })
    : [];
  if (elementUuid && !matches.length) {
    throw new Error("Element is not visible in this artboard");
  }

  const rootRect = {
    x: 0,
    y: 0,
    width: Math.max(1, Math.ceil(document.documentElement.scrollWidth || window.innerWidth)),
    height: Math.max(1, Math.ceil(document.documentElement.scrollHeight || window.innerHeight)),
  };

  const resamplingRule =
    imageResampling === "basic"
      ? `img, canvas { image-rendering: pixelated !important; }`
      : "";

  if (elementUuid && contentsOnly) {
    for (const el of matches) {
      el.setAttribute("data-plasmic-export-target", "1");
      el.setAttribute("data-plasmic-export-keep", "1");
      for (const desc of el.querySelectorAll("*")) {
        desc.setAttribute("data-plasmic-export-keep", "1");
      }
      let parent = el.parentElement;
      while (parent) {
        if (!parent.hasAttribute("data-plasmic-export-target")) {
          parent.setAttribute("data-plasmic-export-ancestor", "1");
        }
        parent = parent.parentElement;
      }
    }
    const style = document.createElement("style");
    style.id = "__plasmic_export_style__";
    const bgRule = backgroundColor
      ? `background: ${backgroundColor} !important;`
      : "background: transparent !important;";
    style.textContent = `
      html, body { ${bgRule} overflow: visible !important; }
      *:not([data-plasmic-export-keep]):not([data-plasmic-export-ancestor]) {
        visibility: hidden !important;
      }
      [data-plasmic-export-ancestor]:not(html):not(body) {
        visibility: hidden !important;
        background: transparent !important;
        background-image: none !important;
        border-color: transparent !important;
        box-shadow: none !important;
        outline: none !important;
        overflow: visible !important;
        clip-path: none !important;
        filter: none !important;
      }
      [data-plasmic-export-keep] {
        visibility: visible !important;
      }
      ${resamplingRule}
    `;
    document.head.append(style);
  } else if (backgroundColor || resamplingRule) {
    const style = document.createElement("style");
    style.id = "__plasmic_export_style__";
    style.textContent = `${backgroundColor ? `html, body { background: ${backgroundColor} !important; }` : ""}\n${resamplingRule}`;
    document.head.append(style);
  }

  let rect = rootRect;
  if (elementUuid) {
    const rects = matches
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0);
    if (!rects.length) {
      throw new Error("Element has zero rendered dimensions");
    }
    let minX = Math.min(...rects.map((r) => r.left));
    let minY = Math.min(...rects.map((r) => r.top));
    let maxX = Math.max(...rects.map((r) => r.right));
    let maxY = Math.max(...rects.map((r) => r.bottom));

    if (includeBoundingBox) {
      const parseShadows = (raw) => {
        if (!raw || raw === "none") return { top: 0, right: 0, bottom: 0, left: 0 };
        let top = 0, right = 0, bottom = 0, left = 0;
        const parts = raw.split(/,(?![^(]*\))/);
        for (const part of parts) {
          if (/\binset\b/i.test(part)) continue;
          const nums = (part.replace(/(?:rgba?|hsla?|oklch|color)\([^)]*\)/gi, "").match(/-?\d+(?:\.\d+)?px/g) || []).map(parseFloat);
          if (nums.length < 2) continue;
          const ox = nums[0] || 0;
          const oy = nums[1] || 0;
          const blur = Math.max(0, nums[2] || 0);
          const spread = nums[3] || 0;
          const pad = blur + spread;
          left = Math.max(left, pad - ox);
          right = Math.max(right, pad + ox);
          top = Math.max(top, pad - oy);
          bottom = Math.max(bottom, pad + oy);
        }
        return { top, right, bottom, left };
      };
      const parseFilters = (raw) => {
        if (!raw || raw === "none") return { top: 0, right: 0, bottom: 0, left: 0 };
        let top = 0, right = 0, bottom = 0, left = 0;
        const dropRe = /drop-shadow\(([^)]+)\)/gi;
        let m;
        while ((m = dropRe.exec(raw))) {
          const nums = (m[1].replace(/(?:rgba?|hsla?)\([^)]*\)/gi, "").match(/-?\d+(?:\.\d+)?px/g) || []).map(parseFloat);
          const ox = nums[0] || 0;
          const oy = nums[1] || 0;
          const blur = Math.max(0, nums[2] || 0);
          left = Math.max(left, blur - ox);
          right = Math.max(right, blur + ox);
          top = Math.max(top, blur - oy);
          bottom = Math.max(bottom, blur + oy);
        }
        const blurMatch = /blur\(\s*(\d+(?:\.\d+)?)px\s*\)/i.exec(raw);
        if (blurMatch) {
          const b = Math.ceil(parseFloat(blurMatch[1]) * 2);
          left = Math.max(left, b);
          right = Math.max(right, b);
          top = Math.max(top, b);
          bottom = Math.max(bottom, b);
        }
        return { top, right, bottom, left };
      };
      const nodes = [];
      for (const el of matches) {
        nodes.push(el, ...el.querySelectorAll("*"));
      }
      let extraL = 0, extraT = 0, extraR = 0, extraB = 0;
      for (const node of nodes) {
        const cs = getComputedStyle(node);
        const nr = node.getBoundingClientRect();
        if (nr.width <= 0 && nr.height <= 0) continue;
        const s = parseShadows(cs.boxShadow);
        const f = parseFilters(cs.filter);
        const outlinePad =
          cs.outlineStyle && cs.outlineStyle !== "none"
            ? Math.max(0, (parseFloat(cs.outlineWidth) || 0) + (parseFloat(cs.outlineOffset) || 0))
            : 0;
        extraL = Math.max(extraL, s.left + f.left + outlinePad - (nr.left - minX));
        extraT = Math.max(extraT, s.top + f.top + outlinePad - (nr.top - minY));
        extraR = Math.max(extraR, s.right + f.right + outlinePad - (maxX - nr.right));
        extraB = Math.max(extraB, s.bottom + f.bottom + outlinePad - (maxY - nr.bottom));
      }
      minX -= Math.max(0, Math.ceil(extraL));
      minY -= Math.max(0, Math.ceil(extraT));
      maxX += Math.max(0, Math.ceil(extraR));
      maxY += Math.max(0, Math.ceil(extraB));
    }

    const x = Math.floor(minX);
    const y = Math.floor(minY);
    const w = Math.max(1, Math.ceil(maxX) - x);
    const h = Math.max(1, Math.ceil(maxY) - y);
    rect = { x, y, width: w, height: h };
  }

  return rect;
}

function clearTargetInDocument() {
  const existingStyle = document.getElementById("__plasmic_export_style__");
  if (existingStyle) existingStyle.remove();
  for (const el of document.querySelectorAll("[data-plasmic-export-keep], [data-plasmic-export-ancestor], [data-plasmic-export-target]")) {
    el.removeAttribute("data-plasmic-export-keep");
    el.removeAttribute("data-plasmic-export-ancestor");
    el.removeAttribute("data-plasmic-export-target");
  }
}

function extractSvgFromDocument({ elementUuid }) {
  const matches = elementUuid
    ? [...document.querySelectorAll("[data-plasmic-valkey]")].filter((el) => {
        const key = el.getAttribute("data-plasmic-valkey") || "";
        return key.split(".").at(-1) === elementUuid;
      })
    : [];
  const root = matches.length === 1 ? matches[0] : null;
  if (!root) {
    return { kind: "unsupported", reason: "Select a single SVG or icon layer to export as SVG." };
  }
  const svgEl =
    root.tagName.toLowerCase() === "svg"
      ? root
      : root.querySelectorAll("svg").length === 1 &&
          root.textContent.trim() === ""
        ? root.querySelector("svg")
        : null;
  if (svgEl) {
    const clone = svgEl.cloneNode(true);
    const cs = getComputedStyle(svgEl);
    if (!clone.getAttribute("xmlns")) {
      clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    }
    const r = svgEl.getBoundingClientRect();
    if (!clone.getAttribute("width") && r.width > 0) {
      clone.setAttribute("width", String(Math.round(r.width)));
    }
    if (!clone.getAttribute("height") && r.height > 0) {
      clone.setAttribute("height", String(Math.round(r.height)));
    }
    const serializeWithColor = (origNode, cloneNode) => {
      if (origNode.nodeType !== 1 || cloneNode.nodeType !== 1) return;
      const nodeStyle = getComputedStyle(origNode);
      for (const attr of ["fill", "stroke"]) {
        const val = cloneNode.getAttribute(attr);
        if (val === "currentColor") {
          cloneNode.setAttribute(attr, nodeStyle.color || cs.color || "#000000");
        }
      }
      if (!cloneNode.getAttribute("fill") && origNode.tagName.toLowerCase() === "svg" && cs.color) {
        cloneNode.setAttribute("color", cs.color);
      }
      for (let i = 0; i < origNode.children.length; i++) {
        serializeWithColor(origNode.children[i], cloneNode.children[i]);
      }
    };
    serializeWithColor(svgEl, clone);
    return { kind: "inline", svg: clone.outerHTML };
  }
  const imgEl =
    root.tagName.toLowerCase() === "img"
      ? root
      : root.querySelectorAll("img").length === 1 &&
          root.textContent.trim() === ""
        ? root.querySelector("img")
        : null;
  if (imgEl && imgEl.getAttribute("src")) {
    return { kind: "img", src: imgEl.getAttribute("src") };
  }
  return {
    kind: "unsupported",
    reason: "Only SVG image assets and inline SVG icons support lossless SVG export.",
  };
}

function extractPureImageFromDocument({ elementUuid }) {
  const matches = elementUuid
    ? [...document.querySelectorAll("[data-plasmic-valkey]")].filter((el) => {
        const key = el.getAttribute("data-plasmic-valkey") || "";
        return key.split(".").at(-1) === elementUuid;
      })
    : [];
  const root = matches.length === 1 ? matches[0] : null;
  if (!root) return null;
  const hasDecoration = (el) => {
    const cs = getComputedStyle(el);
    const bg = cs.backgroundColor;
    if (bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)") return true;
    if (cs.backgroundImage && cs.backgroundImage !== "none") return true;
    if (
      parseFloat(cs.borderTopWidth) > 0 ||
      parseFloat(cs.borderRightWidth) > 0 ||
      parseFloat(cs.borderBottomWidth) > 0 ||
      parseFloat(cs.borderLeftWidth) > 0
    ) return true;
    if (
      parseFloat(cs.borderTopLeftRadius) > 0 ||
      parseFloat(cs.borderTopRightRadius) > 0 ||
      parseFloat(cs.borderBottomRightRadius) > 0 ||
      parseFloat(cs.borderBottomLeftRadius) > 0 ||
      parseFloat(cs.borderRadius || "0") > 0
    ) return true;
    if (cs.boxShadow && cs.boxShadow !== "none") return true;
    if (cs.filter && cs.filter !== "none") return true;
    if (cs.backdropFilter && cs.backdropFilter !== "none") return true;
    if (parseFloat(cs.opacity || "1") < 0.999) return true;
    if (cs.transform && cs.transform !== "none") return true;
    if (cs.clipPath && cs.clipPath !== "none") return true;
    return false;
  };
  let img = null;
  if (root.tagName.toLowerCase() === "img") {
    img = hasDecoration(root) ? null : root;
  } else if (
    root.textContent.trim() === "" &&
    !hasDecoration(root) &&
    root.querySelectorAll("svg").length === 0 &&
    root.querySelectorAll("img").length === 1
  ) {
    const candidate = root.querySelector("img");
    if (candidate && !hasDecoration(candidate)) {
      img = candidate;
    }
  }
  if (!img) return null;
  const src = img.currentSrc || img.getAttribute("src") || "";
  if (!src) return null;
  const rect = img.getBoundingClientRect();
  return {
    src,
    objectFit: getComputedStyle(img).objectFit || "fill",
    naturalWidth: img.naturalWidth || 0,
    naturalHeight: img.naturalHeight || 0,
    width: Math.max(1, Math.round(rect.width)),
    height: Math.max(1, Math.round(rect.height)),
  };
}

function sniffRasterFormat(bytes, ctypeHint) {
  const mime = String(ctypeHint || "").split(";")[0].trim().toLowerCase();
  if (mime === "image/png") return "png";
  if (mime === "image/jpeg" || mime === "image/jpg") return "jpeg";
  if (mime === "image/webp") return "webp";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) return "webp";
  return null;
}

async function fetchRawAssetBuffer(src, session, baseUrl) {
  if (src.startsWith("data:")) {
    const match = /^data:([^;,]+)?(;base64)?,(.*)$/is.exec(src);
    if (!match) throw new Error("Invalid data URI");
    const mime = (match[1] || "").trim().toLowerCase();
    const bytes = match[2]
      ? Buffer.from(match[3], "base64")
      : Buffer.from(decodeURIComponent(match[3]), "utf8");
    return { bytes, mime };
  }
  const parsed = baseUrl ? new URL(src, baseUrl) : new URL(src);
  if (!["https:", "http:"].includes(parsed.protocol)) {
    throw new Error("Unsupported image URL scheme");
  }
  const res = await session.fetch(parsed.href);
  if (!res.ok) throw new Error(`Image request failed (HTTP ${res.status})`);
  return {
    bytes: Buffer.from(await res.arrayBuffer()),
    mime: (res.headers?.get?.("content-type") || "").split(";")[0].trim().toLowerCase(),
  };
}

async function fetchSvgFromSrc(src, session, baseUrl) {
  if (src.startsWith("data:")) {
    const match = /^data:([^;,]+)(;base64)?,(.*)$/is.exec(src);
    if (!match) {
      throw new Error("Invalid SVG data URI");
    }
    const mime = match[1].trim().toLowerCase();
    if (!mime.includes("svg")) {
      throw new Error("Layer image is not an SVG asset");
    }
    const payload = match[2]
      ? Buffer.from(match[3], "base64")
      : Buffer.from(decodeURIComponent(match[3]), "utf8");
    return payload;
  }
  const parsed = baseUrl ? new URL(src, baseUrl) : new URL(src);
  if (!["https:", "http:"].includes(parsed.protocol)) {
    throw new Error("Unsupported SVG URL scheme");
  }
  const res = await session.fetch(parsed.href);
  if (!res.ok) {
    throw new Error(`SVG request failed (HTTP ${res.status})`);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  const head = bytes.subarray(0, 512).toString("utf8").trimStart();
  const ctype = (res.headers?.get?.("content-type") || "").toLowerCase();
  if (!ctype.includes("svg") && !head.startsWith("<svg") && !(head.startsWith("<?xml") && head.includes("<svg"))) {
    throw new Error("Referenced image is not an SVG asset");
  }
  return bytes;
}

function resolveScale(constraint, baseW, baseH) {
  if (!constraint || typeof constraint !== "object") return 1;
  const val = Number(constraint.value);
  if (!Number.isFinite(val) || val <= 0) return 1;
  if (constraint.type === "width") return baseW > 0 ? val / baseW : 1;
  if (constraint.type === "height") return baseH > 0 ? val / baseH : 1;
  return Math.min(16, Math.max(0.1, val));
}

function sanitizeSvgId(name) {
  const cleaned = String(name || "")
    .trim()
    .replace(/[^\w\-:.]+/g, "_")
    .replace(/^[^A-Za-z_]+/, "");
  return cleaned || "export";
}

function escapeXmlAttr(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function measureSvgSize(svgText, fallbackW = 0, fallbackH = 0) {
  if (typeof svgText === "string") {
    const tagMatch = /<svg\b([^>]*)>/i.exec(svgText);
    if (tagMatch) {
      const attrs = tagMatch[1];
      const wMatch = /\bwidth\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i.exec(attrs);
      const hMatch = /\bheight\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i.exec(attrs);
      const w = wMatch ? Math.round(Number(wMatch[1])) : 0;
      const h = hMatch ? Math.round(Number(hMatch[1])) : 0;
      if (w > 0 && h > 0) {
        return { width: w, height: h };
      }
      const vbMatch =
        /\bviewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i.exec(
          attrs,
        );
      if (vbMatch) {
        const vw = Math.round(Number(vbMatch[1]));
        const vh = Math.round(Number(vbMatch[2]));
        if (vw > 0 && vh > 0) {
          return { width: w || vw, height: h || vh };
        }
      }
    }
  }
  return {
    width: Math.max(0, Math.round(Number(fallbackW) || 0)),
    height: Math.max(0, Math.round(Number(fallbackH) || 0)),
  };
}

function applySvgIdAttribute(svgText, { includeId = false, layerName = "" } = {}) {
  if (!svgText || typeof svgText !== "string") {
    return svgText;
  }
  if (includeId) {
    const safeId = escapeXmlAttr(sanitizeSvgId(layerName));
    return svgText.replace(/<svg\b([^>]*)>/i, (match, attrs) => {
      if (/\bid\s*=/i.test(attrs)) {
        return match;
      }
      return `<svg id="${safeId}"${attrs}>`;
    });
  }
  // Collect IDs referenced by url(#...), href="#...", or xlink:href="#..."
  // so stripping unused id attributes never breaks gradients, clips, or masks.
  const referenced = new Set();
  const refRe = /(?:url\(\s*['"]?#([^'")\s]+)['"]?\s*\)|(?:xlink:)?href\s*=\s*['"]#([^'"]+)['"])/gi;
  let m;
  while ((m = refRe.exec(svgText))) {
    referenced.add(m[1] || m[2]);
  }
  return svgText.replace(/\s+id\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (match, dq, sq) => {
    const idVal = dq !== undefined ? dq : sq;
    return referenced.has(idVal) ? match : "";
  });
}

async function encodeRaster(
  pngBuffer,
  format,
  quality = 90,
  backgroundColor = null,
  options = {},
) {
  const sharp = require("sharp");
  const colorProfile = options.colorProfile || "same";
  const needProfileTransform = colorProfile === "display-p3" || colorProfile === "srgb";
  let pipeline = sharp(pngBuffer);
  if (needProfileTransform) {
    pipeline = pipeline.withIccProfile(colorProfile === "display-p3" ? "p3" : "srgb");
  }
  if (format === "jpeg") {
    const bg = parseColorRgba(backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
    pipeline = pipeline.flatten({ background: { r: bg.r, g: bg.g, b: bg.b } }).jpeg({ quality });
  } else if (format === "webp") {
    const transparent = !backgroundColor;
    pipeline = pipeline.webp({ quality, alphaQuality: transparent ? 100 : 90 });
  } else if (format === "png" && backgroundColor) {
    const bg = parseColorRgba(backgroundColor);
    if (bg && bg.a > 0) {
      pipeline = pipeline.flatten({ background: { r: bg.r, g: bg.g, b: bg.b } }).png();
    } else if (!needProfileTransform) {
      return pngBuffer;
    } else {
      pipeline = pipeline.png();
    }
  } else if (needProfileTransform) {
    pipeline = pipeline.png();
  } else {
    return pngBuffer;
  }
  return pipeline.toBuffer();
}

async function openOffscreenFrame(win, frameInfo, width, height, raster) {
  const html = await frameInfo.frame.executeJavaScript(js(snapshotDocument, { fullContent: false }));
  const preview = new BrowserWindow({
    show: false,
    width: Math.max(1, Math.min(MAX_EXPORT_SIDE, Math.ceil(width))),
    height: Math.max(1, Math.min(MAX_EXPORT_SIDE, Math.ceil(height))),
    enableLargerThanScreen: true,
    useContentSize: true,
    webPreferences: {
      devTools: !app.isPackaged,
      session: win.webContents.session,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      offscreen: raster,
      backgroundThrottling: false,
    },
  });
  preview.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  preview.webContents.on("will-navigate", (event) => event.preventDefault());
  let exportToken;
  try {
    let targetUrl;
    if (isExportHtmlProtocolEnabled()) {
      let origin;
      try {
        origin = new URL(frameInfo.frame.url).origin;
      } catch {
        origin = undefined;
      }
      if (!origin || !/^https:$/i.test(new URL(origin).protocol)) {
        try {
          origin = new URL(win.webContents.getURL()).origin;
        } catch {
          origin = undefined;
        }
      }
      if (origin && /^https:$/i.test(new URL(origin).protocol)) {
        exportToken = registerExportHtml(html);
        targetUrl = `${origin}${exportHtmlPath(exportToken)}`;
      }
    }
    await preview.loadURL(
      targetUrl || "data:text/html;charset=utf-8," + encodeURIComponent(html),
    );
    await preview.webContents.executeJavaScript(js(readyDocument));
    return {
      preview,
      dispose: () => {
        if (exportToken) deleteExportHtml(exportToken);
        if (!preview.isDestroyed()) preview.destroy();
      },
    };
  } catch (error) {
    if (exportToken) deleteExportHtml(exportToken);
    if (!preview.isDestroyed()) preview.destroy();
    throw error;
  }
}

async function renderJobBuffers(win, items, signal, onProgress, options = {}) {
  const results = [];
  const byFrame = new Map();
  for (const item of items) {
    const inspectionKey = item.inspectionId ?? options.inspectionId ?? "";
    const frameKey = item.frameUuid || "__default__";
    const key = `${inspectionKey}\0${frameKey}`;
    if (!byFrame.has(key)) {
      byFrame.set(key, {
        inspectionId: inspectionKey || undefined,
        frameKey,
        frameItems: [],
      });
    }
    byFrame.get(key).frameItems.push(item);
  }

  const framesByInspection = new Map();
  const loadFrames = async (inspectionId) => {
    const k = inspectionId || "__live__";
    if (!framesByInspection.has(k)) {
      framesByInspection.set(
        k,
        await canvasFrames(win, inspectionId, undefined, { summaryOnly: true }, signal),
      );
    }
    return framesByInspection.get(k);
  };

  let completed = 0;
  for (const { inspectionId, frameKey, frameItems } of byFrame.values()) {
    signal?.throwIfAborted();
    let frames;
    try {
      frames = await loadFrames(inspectionId);
    } catch (error) {
      for (const item of frameItems) {
        results.push({ item, ok: false, error: error.message });
      }
      continue;
    }
    const selected =
      frameKey === "__default__"
        ? frames.length === 1
          ? frames[0]
          : null
        : frames.find(({ layout }) => layout.frameUuid === frameKey);
    if (!selected) {
      for (const item of frameItems) {
        results.push({ item, ok: false, error: "Artboard is not currently rendered" });
      }
      continue;
    }

    const viewportW = Number(frameItems[0]?.viewportWidth) || selected.layout.width;
    const viewportH = Number(frameItems[0]?.viewportHeight) || selected.layout.height;
    const needPdf = frameItems.some((item) => item.format === "pdf");
    const needNonPdf = frameItems.some((item) => item.format !== "pdf");
    const openSessions = new Map();
    const getSession = async (isRaster) => {
      const k = isRaster ? "raster" : "pdf";
      if (!openSessions.has(k)) {
        openSessions.set(
          k,
          await openOffscreenFrame(
            win,
            selected,
            viewportW,
            viewportH,
            isRaster,
          ),
        );
      }
      return openSessions.get(k);
    };

    try {
      if (needNonPdf) {
        const { preview } = await getSession(true);
        const dbg = preview.webContents.debugger;
        dbg.attach("1.3");
        try {
          for (const item of frameItems) {
            if (item.format === "pdf") continue;
            signal?.throwIfAborted();
            try {
              if (!VALID_FORMATS.has(item.format)) {
                throw new Error(`Unsupported export format: ${item.format}`);
              }
              if (item.format === "svg") {
                const svgIdOpts = {
                  includeId: Boolean(item.svgIdAttribute),
                  layerName: item.name,
                };
                if (item.svgSource) {
                  const raw = await fetchSvgFromSrc(item.svgSource, win.webContents.session, selected.frame.url);
                  const svgText = applySvgIdAttribute(raw.toString("utf8"), svgIdOpts);
                  const data = Buffer.from(svgText, "utf8");
                  const size = measureSvgSize(svgText, item.baseWidth, item.baseHeight);
                  results.push({ item, ok: true, data, width: size.width, height: size.height });
                } else {
                  const extracted = await preview.webContents.executeJavaScript(
                    js(extractSvgFromDocument, { elementUuid: item.elementUuid || null }),
                  );
                  if (extracted.kind === "inline") {
                    const svgText = applySvgIdAttribute(extracted.svg, svgIdOpts);
                    const data = Buffer.from(svgText, "utf8");
                    const size = measureSvgSize(svgText, item.baseWidth, item.baseHeight);
                    results.push({ item, ok: true, data, width: size.width, height: size.height });
                  } else if (extracted.kind === "img") {
                    const raw = await fetchSvgFromSrc(extracted.src, win.webContents.session, selected.frame.url);
                    const svgText = applySvgIdAttribute(raw.toString("utf8"), svgIdOpts);
                    const data = Buffer.from(svgText, "utf8");
                    const size = measureSvgSize(svgText, item.baseWidth, item.baseHeight);
                    results.push({ item, ok: true, data, width: size.width, height: size.height });
                  } else if (item.svgOutlineText === false) {
                    const domSvg = await preview.webContents.executeJavaScript(
                      js(serializeDomToSvg, {
                        elementUuid: item.elementUuid || null,
                        backgroundColor: item.backgroundColor || null,
                        contentsOnly: item.contentsOnly !== false,
                        includeBoundingBox: Boolean(item.includeBoundingBox),
                      }),
                    );
                    const inlined = await inlineSvgImageHrefs(
                      domSvg.svg,
                      win.webContents.session,
                      selected.frame.url,
                    );
                    const svgText = applySvgIdAttribute(inlined, svgIdOpts);
                    const data = Buffer.from(svgText, "utf8");
                    const size = measureSvgSize(
                      svgText,
                      domSvg.width || item.baseWidth,
                      domSvg.height || item.baseHeight,
                    );
                    results.push({ item, ok: true, data, width: size.width, height: size.height });
                  } else {
                    const { preview: pdfPreview } = await getSession(false);
                    const { pdf, width, height } = await renderPdfBuffer(pdfPreview, {
                      ...item,
                      constraint: { type: "scale", value: 1 },
                    });
                    const data = await pdfBufferToSvg(pdf, width, height, {
                      svgOutlineText: true,
                      svgIdAttribute: Boolean(item.svgIdAttribute),
                      layerName: item.name,
                    });
                    results.push({ item, ok: true, data, width, height });
                  }
                }
              } else {
                const bg =
                  item.format === "jpeg"
                    ? item.backgroundColor || "#ffffff"
                    : item.backgroundColor || null;
                const needsColorProfile = item.colorProfile === "display-p3" || item.colorProfile === "srgb";
                const needsBasicResample = item.imageResampling === "basic";
                // Quality-first fast path: pure SVG images or undecorated raster <img>
                // nodes bypass CDP screenshot re-encoding whenever the raw asset matches.
                if (
                  item.elementUuid &&
                  !item.includeBoundingBox &&
                  !needsColorProfile &&
                  !needsBasicResample &&
                  (item.format === "png" || item.format === "jpeg" || item.format === "webp")
                ) {
                  try {
                    const pureImg = await preview.webContents.executeJavaScript(
                      js(extractPureImageFromDocument, { elementUuid: item.elementUuid }),
                    );
                    if (pureImg?.src) {
                      const raw = await fetchRawAssetBuffer(pureImg.src, win.webContents.session, selected.frame.url);
                      const nativeFmt = sniffRasterFormat(raw.bytes, raw.mime);
                      const scale = resolveScale(item.constraint, pureImg.width, pureImg.height);
                      const outW = Math.max(1, Math.round(pureImg.width * scale));
                      const outH = Math.max(1, Math.round(pureImg.height * scale));
                      const matchesNative =
                        nativeFmt === item.format &&
                        !bg &&
                        ((outW === pureImg.naturalWidth && outH === pureImg.naturalHeight) ||
                          (Math.abs(scale - 1) < 0.001 && pureImg.objectFit !== "cover"));
                      if (matchesNative) {
                        results.push({
                          item,
                          ok: true,
                          data: raw.bytes,
                          width: pureImg.naturalWidth || outW,
                          height: pureImg.naturalHeight || outH,
                        });
                        continue;
                      }
                    }
                  } catch {
                    // Fall back to CDP screenshot if raw fetch fails.
                  }
                }
                const rect = await preview.webContents.executeJavaScript(
                  js(prepareTargetInDocument, {
                    elementUuid: item.elementUuid || null,
                    contentsOnly: item.contentsOnly !== false,
                    includeBoundingBox: Boolean(item.includeBoundingBox),
                    backgroundColor: bg,
                    imageResampling: item.imageResampling || "detailed",
                  }),
                );
                const scale = resolveScale(item.constraint, rect.width, rect.height);
                const outW = Math.max(1, Math.round(rect.width * scale));
                const outH = Math.max(1, Math.round(rect.height * scale));
                if (outW > MAX_EXPORT_SIDE || outH > MAX_EXPORT_SIDE || outW * outH > MAX_EXPORT_PIXELS) {
                  throw new Error(`Output size ${outW}×${outH} exceeds export limit (${MAX_EXPORT_SIDE}px / 40MP)`);
                }
                const overrideColor = bg ? parseColorRgba(bg) : { r: 0, g: 0, b: 0, a: 0 };
                if (overrideColor) {
                  await dbg.sendCommand("Emulation.setDefaultBackgroundColorOverride", {
                    color: {
                      r: overrideColor.r,
                      g: overrideColor.g,
                      b: overrideColor.b,
                      a: overrideColor.a,
                    },
                  });
                }
                const captured = await dbg.sendCommand("Page.captureScreenshot", {
                  format: "png",
                  captureBeyondViewport: true,
                  fromSurface: true,
                  clip: {
                    x: rect.x,
                    y: rect.y,
                    width: rect.width,
                    height: rect.height,
                    scale,
                  },
                });
                const pngBuffer = Buffer.from(captured.data, "base64");
                const data = await encodeRaster(pngBuffer, item.format, item.quality || 90, bg, {
                  colorProfile: item.colorProfile || "same",
                });
                results.push({ item, ok: true, data, width: outW, height: outH });
              }
            } catch (error) {
              results.push({ item, ok: false, error: error.message || "Export failed" });
            } finally {
              await preview.webContents.executeJavaScript(js(clearTargetInDocument)).catch(() => {});
              await dbg.sendCommand("Emulation.setDefaultBackgroundColorOverride", {}).catch(() => {});
              completed += 1;
              onProgress?.({ completed, total: items.length });
            }
          }
        } finally {
          try { dbg.detach(); } catch {}
        }
      }

      if (needPdf) {
        const { preview } = await getSession(false);
        for (const item of frameItems) {
          if (item.format !== "pdf") continue;
          signal?.throwIfAborted();
          try {
            const { pdf, width, height } = await renderPdfBuffer(preview, item);
            results.push({ item, ok: true, data: pdf, width, height });
          } catch (error) {
            results.push({ item, ok: false, error: error.message || "PDF export failed" });
          } finally {
            completed += 1;
            onProgress?.({ completed, total: items.length });
          }
        }
      }
    } finally {
      for (const s of openSessions.values()) {
        s.dispose();
      }
    }
  }
  return results;
}

let pdfToSvgModule = null;
function loadPdfToSvg() {
  if (!pdfToSvgModule) {
    pdfToSvgModule = require("./vendor/pdf-to-svg/pdf_to_svg.js");
  }
  return pdfToSvgModule;
}

async function pdfBufferToSvg(pdfBuffer, expectedW, expectedH, options = {}) {
  if (options.svgOutlineText === false) {
    throw new Error(
      "Editable text SVG export requires DOM serialization; pdfBufferToSvg only outputs outlined vector paths.",
    );
  }
  const { pdf_to_svg } = loadPdfToSvg();
  const bytes = Buffer.isBuffer(pdfBuffer) ? pdfBuffer : Buffer.from(pdfBuffer);
  const hasExpected =
    Number.isFinite(expectedW) &&
    expectedW > 0 &&
    Number.isFinite(expectedH) &&
    expectedH > 0;
  let svgText = pdf_to_svg(
    bytes,
    hasExpected ? expectedW : undefined,
    hasExpected ? expectedH : undefined,
  );
  if (options.svgIdAttribute) {
    svgText = applySvgIdAttribute(svgText, {
      includeId: true,
      layerName: options.layerName || "",
    });
  }
  return Buffer.from(svgText, "utf8");
}

async function inlineSvgImageHrefs(svgText, session, baseUrl) {
  const matches = [...svgText.matchAll(/(<image\b[^>]*\bhref=")(https?:\/\/[^"]+)(")/g)];
  if (!matches.length) return svgText;
  const uniqueUrls = [...new Set(matches.map((m) => m[2]))];
  const resolved = new Map();
  let sharpMod = null;
  await Promise.all(
    uniqueUrls.map(async (rawUrl) => {
      const decodedUrl = rawUrl
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">");
      try {
        const asset = await fetchRawAssetBuffer(decodedUrl, session, baseUrl);
        if (!asset?.bytes?.length) return;
        let bytes = asset.bytes;
        let mime = asset.mime || (decodedUrl.toLowerCase().includes(".svg") ? "image/svg+xml" : "image/png");
        if (mime === "image/webp" || /^webp$/i.test(mime)) {
          if (!sharpMod) sharpMod = require("sharp");
          bytes = await sharpMod(bytes).png({ compressionLevel: 9 }).toBuffer();
          mime = "image/png";
        }
        resolved.set(rawUrl, `data:${mime};base64,${bytes.toString("base64")}`);
      } catch {
        // Keep the original URL if the asset cannot be fetched.
      }
    }),
  );
  if (!resolved.size) return svgText;
  const replaced = svgText.replace(
    /(<image\b[^>]*\bhref=")(https?:\/\/[^"]+)(")/g,
    (full, pre, url, post) => (resolved.has(url) ? `${pre}${resolved.get(url)}${post}` : full),
  );
  // Deduplicate repeated large data: URIs into <defs> via <use href="#domimg_N"/>.
  const counts = new Map();
  for (const m of replaced.matchAll(/<image\b[^>]*\bhref="(data:[^"]{256,})"/g)) {
    counts.set(m[1], (counts.get(m[1]) || 0) + 1);
  }
  const shared = new Map();
  const defs = [];
  let idx = 0;
  for (const [uri, count] of counts.entries()) {
    if (count > 1) {
      const id = `domimg_${idx++}`;
      shared.set(uri, id);
      defs.push(`<image id="${id}" href="${uri}" width="1" height="1" preserveAspectRatio="none"/>`);
    }
  }
  if (!shared.size) return replaced;
  const body = replaced.replace(
    /<image\b([^>]*)\bhref="(data:[^"]{256,})"([^>]*)\/>/g,
    (full, pre, uri, post) => {
      const id = shared.get(uri);
      if (!id) return full;
      const attrs = `${pre} ${post}`.replace(/\s*preserveAspectRatio="[^"]*"/g, "");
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

function serializeDomToSvg({
  elementUuid,
  backgroundColor,
}) {
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const parseRgba = (color) => {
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
      "#" +
      [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
    return { hex, a };
  };
  const splitTopLevel = (input) => {
    const items = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < input.length; i++) {
      const ch = input[i];
      if (ch === "(") depth++;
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
  const parseLinearGradient = (bgImage) => {
    const str = String(bgImage || "");
    const idx = str.indexOf("linear-gradient(");
    if (idx < 0) return null;
    let depth = 0;
    let end = -1;
    for (let i = idx + "linear-gradient(".length - 1; i < str.length; i++) {
      if (str[i] === "(") depth++;
      else if (str[i] === ")") {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) return null;
    const args = splitTopLevel(str.slice(idx + "linear-gradient(".length, end));
    if (args.length < 2) return null;
    let deg = 180;
    let stopStart = 0;
    const first = args[0].toLowerCase();
    const degMatch = first.match(/^(-?[\d.]+)deg$/);
    if (degMatch) {
      deg = parseFloat(degMatch[1]);
      stopStart = 1;
    } else if (first.startsWith("to ")) {
      const dir = first.slice(3).trim();
      const dirs = {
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
      if (dir in dirs) deg = dirs[dir];
      stopStart = 1;
    }
    const rawStops = args.slice(stopStart);
    if (rawStops.length < 2) return null;
    const stops = rawStops
      .map((entry, idx2) => {
        const m = entry.match(/^(rgba?\([^)]+\)|#[0-9a-f]+|transparent)(?:\s+(-?[\d.]+)%)?$/i);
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
      .filter(Boolean);
    if (stops.length < 2) return null;
    const rad = ((deg - 90) * Math.PI) / 180;
    const x1 = +(50 - Math.cos(rad) * 50).toFixed(2);
    const y1 = +(50 - Math.sin(rad) * 50).toFixed(2);
    const x2 = +(50 + Math.cos(rad) * 50).toFixed(2);
    const y2 = +(50 + Math.sin(rad) * 50).toFixed(2);
    return { x1, y1, x2, y2, stops };
  };
  const extractBackgroundUrl = (bgImage) => {
    const str = String(bgImage || "");
    const m = str.match(/url\(\s*["']?([^"')]+)["']?\s*\)/i);
    return m ? m[1] : null;
  };
  const collectTextLines = (node, rootRect, fontSize) => {
    const text = node.nodeValue || "";
    const range = document.createRange();
    range.selectNodeContents(node);
    const fullRects = [...range.getClientRects()].filter((r) => r.width > 0 || r.height > 0);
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
    const lines = [];
    let current = null;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === "\n") {
        if (current && current.text.trim()) lines.push(current);
        current = null;
        continue;
      }
      if (ch === "\r") continue;
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const r = [...range.getClientRects()].find((item) => item.width > 0 || item.height > 0);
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

  const target = elementUuid
    ? document.querySelector(`[data-plasmic-uuid="${elementUuid}"]`) ||
      document.getElementById(elementUuid)
    : document.body.firstElementChild || document.body;
  if (!target) {
    throw new Error("Target element not found for editable SVG export");
  }
  const rootRect = target.getBoundingClientRect();
  const rootW = Math.max(1, Math.round(rootRect.width || target.scrollWidth || 1));
  const rootH = Math.max(1, Math.round(rootRect.height || target.scrollHeight || 1));
  const defs = [];
  const parts = [];
  let clipCounter = 0;
  let gradCounter = 0;

  if (backgroundColor) {
    parts.push(
      `<rect x="0" y="0" width="${rootW}" height="${rootH}" fill="${esc(backgroundColor)}"/>`,
    );
  }

  const walk = (node, out) => {
    if (!node) return;
    if (node.nodeType === 3) {
      const text = node.nodeValue;
      if (!text || !text.trim()) return;
      const parent = node.parentElement;
      if (!parent) return;
      const cs = window.getComputedStyle(parent);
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
        cs.letterSpacing && cs.letterSpacing !== "normal" && cs.letterSpacing !== "0px"
          ? `letter-spacing="${esc(cs.letterSpacing)}"`
          : "",
      ]
        .filter(Boolean)
        .join(" ");
      if (lines.length === 1) {
        out.push(`<text x="${lines[0].x}" y="${lines[0].y}" ${textAttrs}>${esc(lines[0].text)}</text>`);
      } else {
        const tspans = lines
          .map((line) => `<tspan x="${line.x}" y="${line.y}">${esc(line.text)}</tspan>`)
          .join("");
        out.push(`<text ${textAttrs}>${tspans}</text>`);
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toLowerCase();
    if (tag === "img" && node.classList?.contains("__wab_img-spacer-svg")) {
      return;
    }
    const cs = window.getComputedStyle(node);
    if (cs.display === "none" || cs.visibility === "hidden") return;
    const opacity = parseFloat(cs.opacity);
    if (Number.isFinite(opacity) && opacity <= 0) return;

    let r = node.getBoundingClientRect();
    if (tag === "img" && (r.width <= 0 || r.height <= 0)) {
      const box = node.closest("picture")?.getBoundingClientRect() || node.parentElement?.getBoundingClientRect();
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
      cs.overflow === "hidden" || cs.overflowX === "hidden" || cs.overflowY === "hidden" ||
      cs.overflow === "clip" || cs.overflowX === "clip" || cs.overflowY === "clip";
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
      const cloned = node.cloneNode(true);
      cloned.setAttribute("x", String(x));
      cloned.setAttribute("y", String(y));
      cloned.setAttribute("width", String(w));
      cloned.setAttribute("height", String(h));
      targetOut.push(cloned.outerHTML);
    } else if (tag === "img") {
      const src = node.currentSrc || node.getAttribute("src") || "";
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
      const bgImage = cs.backgroundImage && cs.backgroundImage !== "none" ? cs.backgroundImage : "";
      const grad = bgImage ? parseLinearGradient(bgImage) : null;
      const bgUrl = bgImage && !grad ? extractBackgroundUrl(bgImage) : null;
      if ((bg && bg.a > 0) || (bc && bc.a > 0) || grad) {
        let fillAttr = `fill="none"`;
        if (bg && bg.a > 0) {
          fillAttr = `fill="${bg.hex}"` + (bg.a < 1 ? ` fill-opacity="${+bg.a.toFixed(3)}"` : "");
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
          bc && bc.a > 0 ? `stroke="${bc.hex}" stroke-width="${+bw.toFixed(2)}"` : "",
          bc && bc.a > 0 && bc.a < 1 ? `stroke-opacity="${+bc.a.toFixed(3)}"` : "",
        ]
          .filter(Boolean)
          .join(" ");
        targetOut.push(`<rect ${rectAttrs}/>`);
      }
      if (bgUrl) {
        const sizeParts = String(cs.backgroundSize || "").trim().split(/\s+/);
        const parseDim = (token, base) => {
          if (!token) return null;
          if (token.endsWith("px")) return parseFloat(token);
          if (token.endsWith("%")) return (parseFloat(token) / 100) * base;
          return null;
        };
        const parsePos = (token, boxSize, imgSize) => {
          const t = String(token || "").trim().toLowerCase();
          if (!t || t === "left" || t === "top") return 0;
          if (t === "center") return imgSize !== null ? (boxSize - imgSize) / 2 : 0;
          if (t === "right" || t === "bottom") return imgSize !== null ? boxSize - imgSize : 0;
          if (t.endsWith("px")) return parseFloat(t);
          if (t.endsWith("%")) return imgSize !== null ? (parseFloat(t) / 100) * (boxSize - imgSize) : 0;
          return 0;
        };
        const sw = parseDim(sizeParts[0], w);
        const sh = parseDim(sizeParts[1] || sizeParts[0], h);
        if (Number.isFinite(sw) && sw > 0 && Number.isFinite(sh) && sh > 0) {
          const posParts = String(cs.backgroundPosition || "").trim().split(/\s+/);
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

async function renderPdfBuffer(preview, item) {
  const { PDFDocument } = require("pdf-lib");
  const bg = item.backgroundColor || null;
  const rect = await preview.webContents.executeJavaScript(
    js(prepareTargetInDocument, {
      elementUuid: item.elementUuid || null,
      contentsOnly: item.contentsOnly !== false,
      includeBoundingBox: Boolean(item.includeBoundingBox),
      backgroundColor: bg,
      imageResampling: item.imageResampling || "detailed",
    }),
  );
  const scale = resolveScale(item.constraint, rect.width, rect.height);
  const pageW = Math.max(1, Math.round(rect.width * scale));
  const pageH = Math.max(1, Math.round(rect.height * scale));
  try {
    if (item.elementUuid) {
      // Print at the full document canvas size (without body transform or
      // shrink-to-fit scaling) and crop to the exact target rect afterward.
      // That prevents Chromium's print engine from auto-shrinking wide artboards.
      const docSize = await preview.webContents.executeJavaScript(`(() => ({
        w: Math.max(${Math.max(1, rect.x + rect.width)}, Math.ceil(document.documentElement.scrollWidth || window.innerWidth)),
        h: Math.max(${Math.max(1, rect.y + rect.height)}, Math.ceil(document.documentElement.scrollHeight || window.innerHeight)),
      }))()`);
      const fullW = Math.min(19000, Math.max(1, docSize.w));
      const fullH = Math.min(19000, Math.max(1, docSize.h));
      await preview.webContents.executeJavaScript(`(() => {
        const s = document.createElement("style");
        s.id = "__plasmic_export_pdf_page__";
        s.textContent = ${JSON.stringify(`@page { size: ${fullW}px ${fullH}px; margin: 0; }
        @media print {
          html, body { width: ${fullW}px !important; height: ${fullH}px !important; margin: 0 !important; padding: 0 !important; overflow: visible !important; background: ${bg || "transparent"} !important; }
        }`)};
        document.head.append(s);
      })()`);
      const rawPdf = await preview.webContents.printToPDF({
        printBackground: true,
        preferCSSPageSize: true,
        scale: 1,
        pageSize: { width: fullW / 96, height: fullH / 96 },
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
      });
      const pdfDoc = await PDFDocument.load(rawPdf);
      const pdfPage = pdfDoc.getPage(0);
      const sz = pdfPage.getSize();
      const ptPerPx = 72 / 96;
      const cropX = Math.max(0, rect.x * ptPerPx);
      const cropY = Math.max(0, sz.height - (rect.y + rect.height) * ptPerPx);
      const cropW = Math.min(sz.width - cropX, rect.width * ptPerPx);
      const cropH = Math.min(sz.height - cropY, rect.height * ptPerPx);
      pdfPage.setCropBox(cropX, cropY, cropW, cropH);
      pdfPage.setMediaBox(cropX, cropY, cropW, cropH);
      return { pdf: Buffer.from(await pdfDoc.save()), width: pageW, height: pageH };
    }
    const frameBgCss = item.transparent
      ? `background: transparent !important;`
      : bg
        ? `background: ${bg} !important;`
        : "";
    await preview.webContents.executeJavaScript(`(() => {
      const s = document.createElement("style");
      s.id = "__plasmic_export_pdf_page__";
      s.textContent = ${JSON.stringify(`@page { size: ${pageW}px ${pageH}px; margin: 0; }
      @media print {
        html, body { width: ${rect.width}px !important; height: ${rect.height}px !important; min-height: 0 !important; max-height: ${rect.height}px !important; margin: 0 !important; padding: 0 !important; overflow: hidden !important; box-sizing: border-box !important; ${frameBgCss} }
      }`)};
      document.head.append(s);
    })()`);
    const pdf = await preview.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      scale,
      pageSize: { width: pageW / 96, height: pageH / 96 },
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
    });
    return { pdf: Buffer.from(pdf), width: pageW, height: pageH };
  } finally {
    await preview.webContents.executeJavaScript(`(() => {
      document.getElementById("__plasmic_export_pdf_page__")?.remove();
    })()`).catch(() => {});
    await preview.webContents.executeJavaScript(js(clearTargetInDocument)).catch(() => {});
  }
}

async function mergePdfBuffers(buffers) {
  const { PDFDocument } = require("pdf-lib");
  const merged = await PDFDocument.create();
  for (const buf of buffers) {
    const src = await PDFDocument.load(buf);
    const pages = await merged.copyPages(src, src.getPageIndices());
    for (const page of pages) {
      merged.addPage(page);
    }
  }
  return Buffer.from(await merged.save());
}

async function writeAtomic(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temp = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temp, data);
    await fs.rename(temp, filePath);
  } finally {
    await fs.rm(temp, { force: true }).catch(() => {});
  }
}

async function exportLayers({
  studio,
  dialogWindow,
  window: legacyWindow,
  items,
  mode = "save",
  zip = false,
  mergePdf = false,
  defaultName = "Export",
  signal,
  onProgress,
}) {
  const studioTarget = studio || legacyWindow;
  const dialogTarget = dialogWindow || legacyWindow;
  if (!Array.isArray(items) || !items.length) {
    return { canceled: false, exported: [], failed: [] };
  }
  if (mode === "preview") {
    const item = items[0];
    const previewFormat = item.format === "svg"
      ? "svg"
      : item.format === "jpeg"
        ? "jpeg"
        : "png";
    const maxPreviewEdge = 1024;
    const baseW = Math.max(1, Number(item.baseWidth) || maxPreviewEdge);
    const baseH = Math.max(1, Number(item.baseHeight) || maxPreviewEdge);
    const previewConstraint =
      item.format === "svg"
        ? item.constraint
        : baseW >= baseH
          ? { type: "width", value: Math.min(maxPreviewEdge, baseW) }
          : { type: "height", value: Math.min(maxPreviewEdge, baseH) };
    const [result] = await renderJobBuffers(
      studioTarget,
      [
        {
          ...item,
          format: previewFormat,
          constraint: previewConstraint,
          quality: item.format === "jpeg" ? item.quality || 85 : 90,
        },
      ],
      signal,
    );
    if (!result?.ok) {
      return { ok: false, error: result?.error || "Preview unavailable" };
    }
    const mime =
      previewFormat === "svg"
        ? "image/svg+xml"
        : previewFormat === "jpeg"
          ? "image/jpeg"
          : "image/png";
    return {
      ok: true,
      dataUrl: `data:${mime};base64,${result.data.toString("base64")}`,
      width: result.width,
      height: result.height,
    };
  }

  if (mode === "clipboard") {
    const item = { ...items[0], format: "png" };
    const [result] = await renderJobBuffers(studioTarget, [item], signal);
    if (!result?.ok) {
      throw new Error(result?.error || "Could not copy layer as PNG");
    }
    const image = nativeImage.createFromBuffer(result.data);
    clipboard.writeImage(image);
    return { ok: true, width: result.width, height: result.height, bytes: result.data.length };
  }

  const allPdf = items.every((item) => item.format === "pdf");
  const shouldMergePdf = Boolean(mergePdf && allPdf && items.length > 1 && !zip);
  const singleFile = items.length === 1 || zip || shouldMergePdf;
  let destination;
  if (singleFile) {
    const targetExt = zip ? "zip" : shouldMergePdf ? "pdf" : items[0].format === "jpeg" ? "jpg" : items[0].format;
    const defaultFile = zip
      ? `${sanitizeSegment(defaultName, "Exports")}.zip`
      : shouldMergePdf
        ? `${sanitizeSegment(defaultName, "Exports")}.pdf`
        : safeRelativePath(items[0].relativePath || items[0].name, items[0].format).split("/").at(-1);
    const chosen = await dialog.showSaveDialog(dialogTarget, {
      defaultPath: defaultFile,
      filters: [{ name: targetExt.toUpperCase(), extensions: [targetExt] }],
    });
    if (chosen.canceled || !chosen.filePath) {
      return { canceled: true, exported: [], failed: [] };
    }
    destination = chosen.filePath;
  } else {
    const chosen = await dialog.showOpenDialog(dialogTarget, {
      properties: ["openDirectory", "createDirectory"],
    });
    if (chosen.canceled || !chosen.filePaths?.[0]) {
      return { canceled: true, exported: [], failed: [] };
    }
    destination = chosen.filePaths[0];
  }

  const rendered = await renderJobBuffers(studioTarget, items, signal, onProgress);
  const succeeded = rendered.filter((r) => r.ok);
  const failed = rendered
    .filter((r) => !r.ok)
    .map((r) => ({ id: r.item.id, name: r.item.name, error: r.error }));

  if (!succeeded.length) {
    return { canceled: false, exported: [], failed, destination };
  }

  const usedPaths = new Set();
  if (zip) {
    const zipEntries = succeeded.map((entry) => {
      const rel = dedupeRelativePath(
        safeRelativePath(entry.item.relativePath || entry.item.name, entry.item.format),
        usedPaths,
      );
      return { name: rel, data: entry.data };
    });
    const zipBuf = createZipBuffer(zipEntries);
    await writeAtomic(destination, zipBuf);
    return {
      canceled: false,
      exported: [{ id: "zip", path: destination, relativePath: path.basename(destination), bytes: zipBuf.length }],
      failed,
      destination,
      zipped: true,
    };
  }

  if (shouldMergePdf) {
    const mergedBuf = await mergePdfBuffers(succeeded.map((entry) => entry.data));
    await writeAtomic(destination, mergedBuf);
    return {
      canceled: false,
      exported: [{ id: "pdf", path: destination, relativePath: path.basename(destination), bytes: mergedBuf.length }],
      failed,
      destination,
      mergedPdf: true,
    };
  }

  if (items.length === 1) {
    await writeAtomic(destination, succeeded[0].data);
    return {
      canceled: false,
      exported: [
        {
          id: succeeded[0].item.id,
          path: destination,
          relativePath: path.basename(destination),
          bytes: succeeded[0].data.length,
        },
      ],
      failed,
      destination,
    };
  }

  const exported = [];
  for (const entry of succeeded) {
    const rel = dedupeRelativePath(
      safeRelativePath(entry.item.relativePath || entry.item.name, entry.item.format),
      usedPaths,
    );
    const fullPath = resolveInsideRoot(destination, rel);
    await writeAtomic(fullPath, entry.data);
    exported.push({
      id: entry.item.id,
      path: fullPath,
      relativePath: rel,
      bytes: entry.data.length,
    });
  }
  return { canceled: false, exported, failed, destination };
}

module.exports = {
  exportLayers,
  renderJobBuffers,
  safeRelativePath,
  dedupeRelativePath,
  parseColorRgba,
  mergePdfBuffers,
  pdfBufferToSvg,
  serializeDomToSvg,
  applySvgIdAttribute,
  measureSvgSize,
  encodeRaster,
  resolveInsideRoot,
};
