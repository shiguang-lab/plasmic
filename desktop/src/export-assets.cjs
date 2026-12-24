const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const MAX_ASSET_BYTES = 20 * 1024 * 1024;
const MAX_RASTER_SIDE = 16383;
const MAX_RASTER_PIXELS = 40_000_000;

const MIME_EXTENSIONS = {
  "image/svg+xml": ".svg",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/avif": ".avif",
};

const FORMAT_MIME = {
  svg: "image/svg+xml",
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

function normalizeMime(raw) {
  if (!raw) return null;
  const lower = String(raw).split(";")[0].trim().toLowerCase();
  return lower === "image/jpg" ? "image/jpeg" : lower;
}

function inferMimeFromUrl(url) {
  if (!url) return null;
  if (url.startsWith("data:")) {
    const match = url.match(/^data:([^;,]+)(?:;[^,]*)?,/i);
    return match ? normalizeMime(match[1]) : null;
  }
  const clean = url.split(/[?#]/)[0].toLowerCase();
  if (clean.endsWith(".svg")) return "image/svg+xml";
  if (clean.endsWith(".png")) return "image/png";
  if (clean.endsWith(".jpg") || clean.endsWith(".jpeg")) return "image/jpeg";
  if (clean.endsWith(".webp")) return "image/webp";
  if (clean.endsWith(".gif")) return "image/gif";
  if (clean.endsWith(".avif")) return "image/avif";
  return null;
}

function decodeDataUri(dataUri) {
  const match = dataUri.match(/^data:([^;,]+)(;base64)?,(.*)$/is);
  if (!match) {
    throw new Error("Unsupported image data URI");
  }
  const mimeType = normalizeMime(match[1]);
  const isBase64 = Boolean(match[2]);
  const payload = match[3];
  const bytes = isBase64
    ? Buffer.from(payload, "base64")
    : Buffer.from(decodeURIComponent(payload), "utf8");
  return { bytes, mimeType };
}

function isSvgMimeOrBytes(mimeType, bytes) {
  if (mimeType === "image/svg+xml") return true;
  if (mimeType && mimeType.startsWith("image/")) return false;
  const head = bytes.subarray(0, 512).toString("utf8").trimStart();
  return head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"));
}

async function fetchAssetBytes(dataUri, fetchFn, allowedOrigin) {
  if (!dataUri || typeof dataUri !== "string") {
    throw new Error("Image asset has no source data");
  }
  let bytes;
  let mimeType;
  if (dataUri.startsWith("data:")) {
    ({ bytes, mimeType } = decodeDataUri(dataUri));
  } else {
    let parsed;
    try {
      parsed = new URL(dataUri);
    } catch {
      throw new Error("Invalid image asset URL");
    }
    if (!["https:", "http:"].includes(parsed.protocol)) {
      throw new Error("Unsupported image asset URL scheme");
    }
    const response = await fetchFn(dataUri);
    if (!response.ok) {
      throw new Error(`Image request failed: HTTP ${response.status}`);
    }
    mimeType = normalizeMime(response.headers?.get?.("content-type")) || inferMimeFromUrl(dataUri);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (bytes.length > MAX_ASSET_BYTES) {
    throw new Error(`Image asset exceeds ${MAX_ASSET_BYTES / (1024 * 1024)} MiB limit`);
  }
  if (!mimeType) {
    mimeType = inferMimeFromUrl(dataUri);
  }
  if (isSvgMimeOrBytes(mimeType, bytes)) {
    mimeType = "image/svg+xml";
  }
  return { bytes, mimeType: mimeType || "application/octet-stream" };
}

function sanitizeFileStem(name, fallback) {
  const cleaned = String(name || "")
    .normalize("NFKC")
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.\-]+|[.\-]+$/g, "")
    .slice(0, 80);
  return cleaned || fallback;
}

function formatScaleSuffix(scale, multiScale) {
  if (!multiScale || scale === 1) return "";
  const label = Number.isInteger(scale) ? String(scale) : String(scale).replace(/\.?0+$/, "");
  return `@${label}x`;
}

function buildExtension(format, mimeType) {
  if (format !== "original") {
    return format === "jpeg" ? ".jpg" : `.${format}`;
  }
  return MIME_EXTENSIONS[mimeType] || ".bin";
}

function mimeToFormat(mimeType) {
  if (mimeType === "image/svg+xml") return "svg";
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/jpeg") return "jpeg";
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/gif") return "gif";
  if (mimeType === "image/avif") return "avif";
  return "bin";
}

async function transformAssetBytes({
  bytes,
  mimeType,
  assetWidth,
  assetHeight,
  format,
  scale,
  maxEdge,
  allowUpscale,
  quality,
  sharpModule,
}) {
  const sourceIsSvg = mimeType === "image/svg+xml";
  const targetFormat = format === "original" ? mimeToFormat(mimeType) : format;
  if (targetFormat === "svg" && !sourceIsSvg) {
    throw new Error(
      "Cannot convert a raster image asset to SVG losslessly; export as 'original'/'png'/'webp' or use vectorize_image for flat artwork",
    );
  }
  const shouldKeepOriginal =
    format === "original" &&
    scale === 1 &&
    !maxEdge;
  if (shouldKeepOriginal || (sourceIsSvg && targetFormat === "svg")) {
    let width = assetWidth ?? null;
    let height = assetHeight ?? null;
    if (!sourceIsSvg && (!width || !height) && sharpModule) {
      try {
        const meta = await sharpModule(bytes).metadata();
        width = meta.width ?? width;
        height = meta.height ?? height;
      } catch {
        // Keep authored metadata when sharp cannot decode.
      }
    }
    return {
      data: bytes,
      format: targetFormat,
      mimeType,
      width,
      height,
      converted: false,
      upscaled: false,
    };
  }
  const sharp = sharpModule || require("sharp");
  let baseWidth;
  let baseHeight;
  let pipeline;
  if (sourceIsSvg) {
    const meta = await sharp(bytes).metadata();
    baseWidth = assetWidth || meta.width || 100;
    baseHeight = assetHeight || meta.height || 100;
    const targetW = Math.max(1, Math.round(baseWidth * scale));
    const targetH = Math.max(1, Math.round(baseHeight * scale));
    const density = Math.min(2400, Math.max(72, Math.round(72 * scale * (baseWidth / (meta.width || baseWidth)))));
    pipeline = sharp(bytes, { density }).resize({
      width: targetW,
      height: targetH,
      fit: "contain",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    });
  } else {
    pipeline = sharp(bytes);
    const meta = await pipeline.metadata();
    baseWidth = meta.width || assetWidth || 1;
    baseHeight = meta.height || assetHeight || 1;
  }

  let upscaled = false;
  if (!sourceIsSvg) {
    let desiredW = Math.max(1, Math.round(baseWidth * scale));
    let desiredH = Math.max(1, Math.round(baseHeight * scale));
    if (maxEdge && Math.max(desiredW, desiredH) > maxEdge) {
      const factor = maxEdge / Math.max(desiredW, desiredH);
      desiredW = Math.max(1, Math.round(desiredW * factor));
      desiredH = Math.max(1, Math.round(desiredH * factor));
    }
    if (desiredW > baseWidth || desiredH > baseHeight) {
      if (allowUpscale) {
        upscaled = true;
      } else {
        desiredW = baseWidth;
        desiredH = baseHeight;
      }
    }
    if (desiredW > MAX_RASTER_SIDE || desiredH > MAX_RASTER_SIDE || desiredW * desiredH > MAX_RASTER_PIXELS) {
      throw new Error(`Exported image (${desiredW}×${desiredH}) exceeds pixel budget`);
    }
    if (desiredW !== baseWidth || desiredH !== baseHeight) {
      pipeline = pipeline.resize({
        width: desiredW,
        height: desiredH,
        fit: "inside",
        withoutEnlargement: !allowUpscale,
      });
    }
  } else if (maxEdge) {
    const outW = Math.round(baseWidth * scale);
    const outH = Math.round(baseHeight * scale);
    if (Math.max(outW, outH) > maxEdge) {
      pipeline = pipeline.resize({
        width: maxEdge,
        height: maxEdge,
        fit: "inside",
        withoutEnlargement: true,
      });
    }
  }

  if (targetFormat === "png") {
    pipeline = pipeline.png();
  } else if (targetFormat === "jpeg") {
    pipeline = pipeline.flatten({ background: { r: 255, g: 255, b: 255 } }).jpeg({ quality });
  } else if (targetFormat === "webp") {
    pipeline = pipeline.webp({ quality, alphaQuality: 100 });
  } else if (targetFormat === "avif") {
    pipeline = pipeline.avif({ quality });
  } else if (targetFormat === "gif") {
    pipeline = pipeline.gif();
  }

  const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
  return {
    data,
    format: targetFormat,
    mimeType: FORMAT_MIME[targetFormat] || mimeType,
    width: info.width,
    height: info.height,
    converted: format !== "original" && targetFormat !== mimeToFormat(mimeType),
    upscaled,
  };
}

async function exportAssets({
  assets,
  input,
  fetchFn,
  allowedOrigin,
  sharpModule,
  signal,
}) {
  if (!assets.length) {
    throw new Error("No matching image assets found");
  }
  const format = input.format || "original";
  const hasOutputDir = typeof input.outputDir === "string" && input.outputDir.length > 0;
  const hasOutputPath = typeof input.outputPath === "string" && input.outputPath.length > 0;
  if (hasOutputDir === hasOutputPath) {
    throw new Error("Specify exactly one of outputDir or outputPath");
  }
  if (hasOutputDir && !path.isAbsolute(input.outputDir)) {
    throw new Error("outputDir must be an absolute path");
  }
  if (hasOutputPath && !path.isAbsolute(input.outputPath)) {
    throw new Error("outputPath must be an absolute path");
  }
  if (hasOutputPath && assets.length !== 1) {
    throw new Error("outputPath can only be used when exactly 1 asset matches; use outputDir for multiple assets");
  }
  if (input.scale !== undefined && input.scales !== undefined) {
    throw new Error("Specify either scale or scales, not both");
  }
  const scales = Array.isArray(input.scales) && input.scales.length > 0
    ? input.scales
    : [input.scale ?? 1];
  if (scales.length > 1 && format === "svg") {
    throw new Error("scales cannot be combined with format 'svg'");
  }
  if (hasOutputPath && scales.length > 1 && format === "original") {
    throw new Error("scales requires a target raster format ('png', 'jpeg', or 'webp')");
  }
  const quality = input.quality ?? 90;
  const naming = input.naming || "semantic";
  const overwrite = Boolean(input.overwrite);
  const allowUpscale = Boolean(input.allowUpscale);
  const maxEdge = input.maxEdge;

  if (hasOutputDir) {
    await fs.mkdir(input.outputDir, { recursive: true });
  } else {
    await fs.mkdir(path.dirname(input.outputPath), { recursive: true });
  }

  const usedStems = new Map();
  const exported = [];
  for (const asset of assets) {
    signal?.throwIfAborted();
    const { bytes, mimeType } = await fetchAssetBytes(asset.dataUri, fetchFn, allowedOrigin);
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    let stem;
    if (naming === "uuid") {
      stem = sanitizeFileStem(asset.uuid, asset.uuid);
    } else if (naming === "hash") {
      stem = sha256.slice(0, 16);
    } else {
      stem = sanitizeFileStem(asset.name, asset.uuid);
      if (usedStems.has(stem)) {
        stem = `${stem}-${sanitizeFileStem(asset.uuid, sha256.slice(0, 6)).slice(0, 8)}`;
      }
      usedStems.set(stem, asset.uuid);
    }

    for (const scale of scales) {
      signal?.throwIfAborted();
      const result = await transformAssetBytes({
        bytes,
        mimeType,
        assetWidth: asset.width,
        assetHeight: asset.height,
        format,
        scale,
        maxEdge,
        allowUpscale,
        quality,
        sharpModule,
      });
      const ext = buildExtension(format, result.mimeType);
      const scaleSuffix = formatScaleSuffix(scale, scales.length > 1);
      let filePath;
      if (hasOutputPath) {
        if (scales.length > 1 && scale !== 1) {
          const parsed = path.parse(input.outputPath);
          filePath = path.join(parsed.dir, `${parsed.name}${scaleSuffix}${parsed.ext || ext}`);
        } else {
          filePath = input.outputPath;
        }
      } else {
        filePath = path.join(input.outputDir, `${stem}${scaleSuffix}${ext}`);
      }
      await fs.writeFile(filePath, result.data, { flag: overwrite ? "w" : "wx" });
      exported.push({
        path: filePath,
        assetUuid: asset.uuid,
        cssVar: asset.cssVar,
        name: asset.name,
        format: result.format,
        mimeType: result.mimeType,
        scale,
        width: result.width,
        height: result.height,
        bytes: result.data.length,
        sha256: crypto.createHash("sha256").update(result.data).digest("hex"),
        converted: result.converted,
        upscaled: result.upscaled,
      });
    }
  }
  return {
    exported,
    count: exported.length,
    ...(hasOutputDir ? { outputDir: input.outputDir } : {}),
  };
}

module.exports = {
  exportAssets,
  fetchAssetBytes,
  transformAssetBytes,
  sanitizeFileStem,
  decodeDataUri,
};
