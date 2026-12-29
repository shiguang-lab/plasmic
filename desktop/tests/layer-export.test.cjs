const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { PDFDocument, rgb } = require("pdf-lib");
const Module = require("node:module");
const originalLoad = Module._load;
Module._load = function (name, ...args) {
  return name === "electron"
    ? { app: { isPackaged: false }, BrowserWindow: class {}, clipboard: {}, dialog: {}, nativeImage: {} }
    : originalLoad.call(this, name, ...args);
};
const { createZipBuffer, normalizeZipPath } = require("../src/zip-writer.cjs");
const {
  safeRelativePath,
  dedupeRelativePath,
  parseColorRgba,
  resolveInsideRoot,
  mergePdfBuffers,
  pdfBufferToSvg,
  applySvgIdAttribute,
  encodeRaster,
} = require("../src/layer-export.cjs");
Module._load = originalLoad;

test("zip-writer creates valid archives with nested UTF-8 paths", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "plasmic-zip-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const archive = createZipBuffer([
    { name: "icon/首页@2x.png", data: Buffer.from("hello-png-content-".repeat(20)) },
    { name: "raw/tiny.svg", data: Buffer.from("<svg/>") },
    { name: "../escape/file.txt", data: Buffer.from("safe") },
  ]);
  const zipPath = path.join(dir, "out.zip");
  const outDir = path.join(dir, "extracted");
  await fs.writeFile(zipPath, archive);
  await fs.mkdir(outDir);
  if (process.platform === "darwin") {
    execFileSync("/usr/bin/ditto", ["-x", "-k", zipPath, outDir]);
    assert.equal(await fs.readFile(path.join(outDir, "raw/tiny.svg"), "utf8"), "<svg/>");
    assert.equal(await fs.readFile(path.join(outDir, "escape/file.txt"), "utf8"), "safe");
    assert.equal(
      await fs.readFile(path.join(outDir, "icon/首页@2x.png"), "utf8"),
      "hello-png-content-".repeat(20),
    );
  } else if (process.platform === "linux") {
    // Info-ZIP `unzip` on Ubuntu does not reliably decode UTF-8 flag (0x0800);
    // Python's zipfile module strictly honors UTF-8 entry names.
    execFileSync(
      "python3",
      ["-c", "import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])", zipPath, outDir],
    );
    assert.equal(await fs.readFile(path.join(outDir, "raw/tiny.svg"), "utf8"), "<svg/>");
    assert.equal(await fs.readFile(path.join(outDir, "escape/file.txt"), "utf8"), "safe");
    assert.equal(
      await fs.readFile(path.join(outDir, "icon/首页@2x.png"), "utf8"),
      "hello-png-content-".repeat(20),
    );
  }
  assert.equal(normalizeZipPath("../a/./b/c.png"), "a/b/c.png");
});

test("layer-export path helpers sanitize nested paths, dedupe, and block traversal", () => {
  assert.equal(safeRelativePath("icon / home@2x", "png"), "icon/home@2x.png");
  assert.equal(safeRelativePath("photo.jpeg", "jpeg"), "photo.jpg");
  assert.equal(safeRelativePath("../evil:dir/name*", "webp"), "evil-dir/name.webp");
  const used = new Set();
  assert.equal(dedupeRelativePath("a/b.png", used), "a/b.png");
  assert.equal(dedupeRelativePath("a/b.png", used), "a/b-2.png");
  assert.throws(() => resolveInsideRoot("/tmp/out", "../escape.png"), /Invalid export output path/);
  assert.equal(resolveInsideRoot("/tmp/out", "sub/a.png"), path.resolve("/tmp/out/sub/a.png"));
});

test("parseColorRgba parses hex, rgb, rgba, and transparent", () => {
  assert.deepEqual(parseColorRgba("#fff"), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseColorRgba("#11223380"), { r: 17, g: 34, b: 51, a: 128 / 255 });
  assert.deepEqual(parseColorRgba("rgba(10, 20, 30, 0.5)"), { r: 10, g: 20, b: 30, a: 0.5 });
  assert.deepEqual(parseColorRgba("transparent"), { r: 0, g: 0, b: 0, a: 0 });
  assert.equal(parseColorRgba("not-a-color"), null);
});

test("mergePdfBuffers merges multiple single-page PDFs in order", async () => {
  const makePdf = async (w, h) => {
    const doc = await PDFDocument.create();
    doc.addPage([w, h]);
    return Buffer.from(await doc.save());
  };
  const mergedBytes = await mergePdfBuffers([await makePdf(300, 400), await makePdf(500, 600)]);
  const merged = await PDFDocument.load(mergedBytes);
  assert.equal(merged.getPageCount(), 2);
  assert.deepEqual(merged.getPage(0).getSize(), { width: 300, height: 400 });
  assert.deepEqual(merged.getPage(1).getSize(), { width: 500, height: 600 });
});

test("pdfBufferToSvg converts PDF pages into pixel-scaled SVG output via mupdf", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([(240 * 72) / 96, (120 * 72) / 96]);
  page.drawRectangle({ x: 8, y: 8, width: 100, height: 60, color: rgb(0.2, 0.5, 0.9) });
  const pdf = Buffer.from(await doc.save());

  const svgBuf = await pdfBufferToSvg(pdf);
  const svg = svgBuf.toString("utf8");
  assert.match(svg, /^<svg\b/);
  assert.match(svg, /width="240"/);
  assert.match(svg, /height="120"/);
  assert.match(svg, /viewBox="0 0 240 120"/);

  // Oversized PDF page (e.g. US Letter fallback) crops cleanly to expected pixel bounds.
  const letterDoc = await PDFDocument.create();
  letterDoc.addPage([612, 792]);
  const letterPdf = Buffer.from(await letterDoc.save());
  const croppedSvg = (await pdfBufferToSvg(letterPdf, 375, 812)).toString("utf8");
  assert.match(croppedSvg, /width="375"/);
  assert.match(croppedSvg, /height="812"/);
  assert.match(croppedSvg, /viewBox="0 0 375 812"/);

  // Respects svgOutlineText (path vs text) and svgIdAttribute options.
  const textDoc = await PDFDocument.create();
  const textPage = textDoc.addPage([200, 100]);
  textPage.drawText("Hello", { x: 10, y: 50, size: 20, color: rgb(0, 0, 0) });
  const textPdf = Buffer.from(await textDoc.save());

  const outlined = (await pdfBufferToSvg(textPdf, 0, 0, { svgOutlineText: true })).toString("utf8");
  assert.match(outlined, /<path\b/);
  assert.doesNotMatch(outlined, /<text\b/);

  const editable = (
    await pdfBufferToSvg(textPdf, 0, 0, {
      svgOutlineText: false,
      svgIdAttribute: true,
      layerName: "Card Header",
    })
  ).toString("utf8");
  assert.match(editable, /<text\b/);
  assert.match(editable, /^<svg id="Card_Header"/);
});

test("applySvgIdAttribute strips unreferenced ids while preserving defs references", () => {
  const src =
    '<svg xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="clipA"/></defs><g id="layer1" clip-path="url(#clipA)"/></svg>';
  const stripped = applySvgIdAttribute(src, { includeId: false });
  assert.match(stripped, /id="clipA"/);
  assert.doesNotMatch(stripped, /id="layer1"/);
  const included = applySvgIdAttribute(src, { includeId: true, layerName: "My Icon" });
  assert.match(included, /^<svg id="My_Icon"/);
  assert.match(included, /id="layer1"/);
});

test("encodeRaster embeds distinct ICC profiles for sRGB and Display P3", async () => {
  const sharp = require("../node_modules/sharp");
  const basePng = await sharp({
    create: { width: 4, height: 4, channels: 4, background: { r: 255, g: 32, b: 32, alpha: 1 } },
  })
    .png()
    .toBuffer();
  const srgbBuf = await encodeRaster(basePng, "png", 90, null, { colorProfile: "srgb" });
  const p3Buf = await encodeRaster(basePng, "png", 90, null, { colorProfile: "display-p3" });
  const srgbMeta = await sharp(srgbBuf).metadata();
  const p3Meta = await sharp(p3Buf).metadata();
  assert.ok(srgbMeta.icc && srgbMeta.icc.length > 0);
  assert.ok(p3Meta.icc && p3Meta.icc.length > 0);
  assert.equal(srgbMeta.icc.equals(p3Meta.icc), false);
});
