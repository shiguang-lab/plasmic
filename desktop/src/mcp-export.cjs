const fs = require("node:fs/promises");
const path = require("node:path");
const {
  renderJobBuffers,
  mergePdfBuffers,
  safeRelativePath,
  dedupeRelativePath,
} = require("./layer-export.cjs");
const { createZipBuffer } = require("./zip-writer.cjs");

const GRAPHIC_FORMATS = new Set(["png", "jpeg", "webp", "pdf", "svg"]);
const ALL_FORMATS = new Set([...GRAPHIC_FORMATS, "html"]);
const HTML_UNSUPPORTED_OPTIONS = [
  "transparent",
  "backgroundColor",
  "contentsOnly",
  "includeBoundingBox",
  "colorProfile",
  "imageResampling",
  "svgIdAttribute",
  "svgOutlineText",
  "scale",
];

function extMatches(filePath, format) {
  const ext = path.extname(filePath).toLowerCase();
  return format === "jpeg" ? ext === ".jpg" || ext === ".jpeg" : ext === "." + format;
}

function scaleOutputPath(outputPath, scale, multiScale) {
  if (!multiScale || scale === 1) return outputPath;
  const parsed = path.parse(outputPath);
  const label = Number.isInteger(scale) ? String(scale) : String(scale).replace(/\.?0+$/, "");
  return path.join(parsed.dir, `${parsed.name}@${label}x${parsed.ext}`);
}

async function assertOutputsAvailable(paths, overwrite) {
  if (overwrite) return;
  for (const targetPath of paths) {
    try {
      await fs.access(targetPath);
      const err = new Error(`EEXIST: file already exists, open '${targetPath}'`);
      err.code = "EEXIST";
      throw err;
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
  }
}

function validateExportDesignInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Arguments must be an object");
  }
  if (!input.outputPath || !path.isAbsolute(input.outputPath)) {
    throw new Error("outputPath must be absolute");
  }
  const hasItems = Array.isArray(input.items) && input.items.length > 0;
  const outExt = path.extname(input.outputPath).toLowerCase();

  if (hasItems) {
    if (input.items.length > 30) {
      throw new Error("items supports at most 30 export targets");
    }
    const mixedTopLevel = [
      "componentUuid",
      "frameUuid",
      "elementUuid",
      "artboardElementUuid",
      "scale",
      "scales",
      "width",
      "height",
    ].filter((key) => input[key] !== undefined);
    if (mixedTopLevel.length > 0) {
      throw new Error(
        `Cannot combine items with top-level ${mixedTopLevel.join(", ")}; specify target options inside each item`,
      );
    }
    if (input.zip && input.mergePdf) {
      throw new Error("Specify either zip:true or mergePdf:true, not both");
    }
    if (input.format === "html") {
      throw new Error("html format is only supported for single-target export_design");
    }
    const asZip = Boolean(input.zip) || (!input.mergePdf && outExt === ".zip");
    const asMergePdf =
      !asZip &&
      (input.mergePdf === true || input.format === "pdf" || outExt === ".pdf");
    if (!asZip && !asMergePdf) {
      throw new Error(
        "Multi-item export_design requires zip:true (.zip) or mergePdf:true with format:'pdf' (.pdf)",
      );
    }
    if (asZip && outExt !== ".zip") {
      throw new Error("outputPath must end with .zip when zip is true");
    }
    if (asMergePdf && outExt !== ".pdf") {
      throw new Error("outputPath must end with .pdf when merging PDFs");
    }
    for (let i = 0; i < input.items.length; i += 1) {
      const spec = input.items[i] || {};
      const fmt = spec.format || (asMergePdf ? "pdf" : input.format || "png");
      if (fmt === "html") {
        throw new Error("html format is only supported for single-target export_design");
      }
      if (!GRAPHIC_FORMATS.has(fmt)) {
        throw new Error(`Unsupported export format for item ${i + 1}: ${fmt}`);
      }
      if (asMergePdf && fmt !== "pdf") {
        throw new Error("All items must use format 'pdf' when merging into a single PDF");
      }
      if (spec.transparent && fmt === "jpeg") {
        throw new Error("transparent is not supported for jpeg format");
      }
    }
    return { mode: asZip ? "zip" : "mergePdf", outputPaths: [input.outputPath] };
  }

  if (input.zip || input.mergePdf) {
    throw new Error("zip and mergePdf require multi-target items");
  }
  if (!input.format) {
    throw new Error("format is required for single-target export_design");
  }
  if (!ALL_FORMATS.has(input.format)) {
    throw new Error(`Unsupported export format: ${input.format}`);
  }
  if (!extMatches(input.outputPath, input.format)) {
    throw new Error("File extension must match export format");
  }
  if (input.scale !== undefined && input.scales !== undefined) {
    throw new Error("Specify either scale or scales, not both");
  }
  const isMultiScale = Array.isArray(input.scales) && input.scales.length > 0;
  if (isMultiScale && ["html", "pdf", "svg"].includes(input.format)) {
    throw new Error("scales is only supported for raster formats (png, jpeg, webp)");
  }
  if (input.format === "html") {
    const unsupported = HTML_UNSUPPORTED_OPTIONS.filter(
      (key) => input[key] !== undefined,
    );
    if (unsupported.length > 0) {
      throw new Error(
        `html snapshot export does not support: ${unsupported.join(", ")}`,
      );
    }
    return { mode: "html", outputPaths: [input.outputPath] };
  }
  if (input.transparent && input.format === "jpeg") {
    throw new Error("transparent is not supported for jpeg format");
  }
  const outputPaths = isMultiScale
    ? input.scales.map((s) => scaleOutputPath(input.outputPath, s, true))
    : [input.outputPath];
  return {
    mode: isMultiScale ? "multiScale" : "single",
    outputPaths,
  };
}

function buildLayerItem(spec, input, fallbackFormat, idx, scaleOverride) {
  const format = spec.format || fallbackFormat;
  const scaleVal = scaleOverride ?? spec.scale;
  // For artboards (!elementUuid), width/height set the offscreen viewport size
  // so layout renders at that exact viewport instead of double-scaling afterward.
  const constraint =
    scaleVal !== undefined
      ? { type: "scale", value: scaleVal }
      : spec.elementUuid && spec.width !== undefined
        ? { type: "width", value: spec.width }
        : spec.elementUuid && spec.height !== undefined
          ? { type: "height", value: spec.height }
          : { type: "scale", value: 1 };
  const bg =
    spec.backgroundColor !== undefined
      ? spec.backgroundColor
      : spec.transparent
        ? null
        : format === "jpeg"
          ? "#ffffff"
          : null;
  const label =
    spec.name ||
    spec.elementUuid ||
    spec.componentUuid ||
    spec.frameUuid ||
    `export-${idx + 1}`;
  return {
    id: `mcp-${idx}`,
    name: label,
    relativePath: label,
    frameUuid: spec.frameUuid || undefined,
    elementUuid: spec.elementUuid || undefined,
    format,
    constraint,
    colorProfile: spec.colorProfile || input.colorProfile || "same",
    imageResampling: spec.imageResampling || input.imageResampling || "detailed",
    contentsOnly:
      format === "pdf"
        ? false
        : spec.contentsOnly !== undefined
          ? Boolean(spec.contentsOnly)
          : input.contentsOnly !== undefined
            ? Boolean(input.contentsOnly)
            : true,
    includeBoundingBox: Boolean(
      spec.includeBoundingBox ?? input.includeBoundingBox,
    ),
    svgIdAttribute: Boolean(spec.svgIdAttribute ?? input.svgIdAttribute),
    svgOutlineText:
      spec.svgOutlineText !== undefined
        ? Boolean(spec.svgOutlineText)
        : input.svgOutlineText !== undefined
          ? Boolean(input.svgOutlineText)
          : true,
    transparent: Boolean(spec.transparent && format !== "jpeg"),
    backgroundColor: bg,
    quality: spec.quality ?? input.quality ?? (format === "pdf" ? 75 : 90),
    ...(!spec.elementUuid && spec.width !== undefined
      ? { viewportWidth: spec.width }
      : {}),
    ...(!spec.elementUuid && spec.height !== undefined
      ? { viewportHeight: spec.height }
      : {}),
  };
}

async function runMcpExportDesign({
  controller,
  win,
  input,
  signal,
  exportCanvas,
}) {
  const plan = validateExportDesignInput(input);
  const overwrite = Boolean(input.overwrite);
  const writeFlag = overwrite ? "w" : "wx";

  // Pre-check all destination paths before launching any offscreen renderer.
  await assertOutputsAvailable(plan.outputPaths, overwrite);

  if (plan.mode === "html") {
    return controller.inspectCanvas(
      input,
      (inspectionId) => exportCanvas(win, { ...input, inspectionId }, signal),
      true,
    );
  }

  if (plan.mode === "zip" || plan.mode === "mergePdf") {
    const rendered = [];
    for (let i = 0; i < input.items.length; i += 1) {
      const spec = input.items[i];
      const fallbackFormat = plan.mode === "mergePdf" ? "pdf" : input.format || "png";
      const jobItem = buildLayerItem(spec, input, fallbackFormat, i);
      const result = await controller.inspectCanvas(
        spec,
        async (inspectionId) => {
          const [entry] = await renderJobBuffers(
            win,
            [jobItem],
            signal,
            undefined,
            { inspectionId },
          );
          return entry;
        },
        true,
      );
      if (!result?.ok) {
        throw new Error(result?.error || `Export failed for item ${i + 1}`);
      }
      rendered.push(result);
    }
    if (plan.mode === "mergePdf") {
      const mergedBuf = await mergePdfBuffers(rendered.map((r) => r.data));
      signal?.throwIfAborted();
      await fs.writeFile(input.outputPath, mergedBuf, { flag: writeFlag });
      return {
        path: input.outputPath,
        format: "pdf",
        pages: rendered.length,
        bytes: mergedBuf.length,
        mergedPdf: true,
        interactive: false,
        rendering: "static",
      };
    }
    const usedPaths = new Set();
    const zipEntries = rendered.map((entry) => ({
      name: dedupeRelativePath(
        safeRelativePath(
          entry.item.relativePath || entry.item.name,
          entry.item.format,
        ),
        usedPaths,
      ),
      data: entry.data,
    }));
    const zipBuf = createZipBuffer(zipEntries);
    signal?.throwIfAborted();
    await fs.writeFile(input.outputPath, zipBuf, { flag: writeFlag });
    return {
      path: input.outputPath,
      format: "zip",
      count: zipEntries.length,
      bytes: zipBuf.length,
      zipped: true,
      items: zipEntries.map((entry) => ({
        path: entry.name,
        bytes: entry.data.length,
      })),
      interactive: false,
      rendering: "static",
    };
  }

  const isMultiScale = plan.mode === "multiScale";
  const targetScales = isMultiScale
    ? input.scales
    : [input.scale !== undefined ? input.scale : undefined];
  const rendered = await controller.inspectCanvas(
    input,
    async (inspectionId) => {
      const jobs = targetScales.map((scaleVal, idx) =>
        buildLayerItem(input, input, input.format, idx, scaleVal),
      );
      return renderJobBuffers(win, jobs, signal, undefined, { inspectionId });
    },
    true,
  );
  const exports = [];
  for (let i = 0; i < rendered.length; i += 1) {
    const entry = rendered[i];
    if (!entry?.ok) {
      throw new Error(entry?.error || "Export failed");
    }
    const scaleVal =
      entry.item.constraint.type === "scale" ? entry.item.constraint.value : 1;
    const targetPath = scaleOutputPath(input.outputPath, scaleVal, isMultiScale);
    signal?.throwIfAborted();
    await fs.writeFile(targetPath, entry.data, { flag: writeFlag });
    exports.push({
      path: targetPath,
      format: input.format,
      scale: scaleVal,
      width: entry.width,
      height: entry.height,
      bytes: entry.data.length,
      transparent: Boolean(input.transparent && input.format !== "jpeg"),
    });
  }
  if (isMultiScale) {
    return {
      exports,
      format: input.format,
      interactive: false,
      rendering: "static",
    };
  }
  return {
    ...exports[0],
    interactive: false,
    rendering: "static",
  };
}

module.exports = {
  runMcpExportDesign,
  validateExportDesignInput,
  buildLayerItem,
  assertOutputsAvailable,
  scaleOutputPath,
};
