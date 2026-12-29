const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const originalLoad = Module._load;
Module._load = function (name, ...args) {
  return name === "electron"
    ? { app: { isPackaged: false }, BrowserWindow: class {}, clipboard: {}, dialog: {}, nativeImage: {} }
    : originalLoad.call(this, name, ...args);
};
const {
  validateExportDesignInput,
  buildLayerItem,
  assertOutputsAvailable,
  scaleOutputPath,
} = require("../src/mcp-export.cjs");
const { measureSvgSize } = require("../src/layer-export.cjs");
Module._load = originalLoad;

test("validateExportDesignInput enforces clean mutual exclusions and formats", () => {
  const outPng = path.resolve(os.tmpdir(), "out.png");
  const outJpg = path.resolve(os.tmpdir(), "out.jpg");
  const outHtml = path.resolve(os.tmpdir(), "out.html");
  const outPdf = path.resolve(os.tmpdir(), "book.pdf");
  const outZip = path.resolve(os.tmpdir(), "pack.zip");
  const outA = path.resolve(os.tmpdir(), "a.png");

  assert.throws(
    () => validateExportDesignInput({ format: "png", outputPath: "rel.png" }),
    /absolute/,
  );
  assert.throws(
    () => validateExportDesignInput({ format: "png", outputPath: outA, zip: true }),
    /require multi-target items/,
  );
  assert.throws(
    () => validateExportDesignInput({ format: "png", outputPath: outA, mergePdf: true }),
    /require multi-target items/,
  );
  assert.throws(
    () =>
      validateExportDesignInput({
        componentUuid: "p1",
        items: [{ componentUuid: "p2" }],
        zip: true,
        outputPath: outZip,
      }),
    /Cannot combine items with top-level componentUuid/,
  );
  assert.throws(
    () =>
      validateExportDesignInput({
        items: [{ componentUuid: "p1" }],
        zip: true,
        mergePdf: true,
        outputPath: outZip,
      }),
    /not both/,
  );
  assert.throws(
    () =>
      validateExportDesignInput({
        items: [{ componentUuid: "p1", format: "html" }],
        zip: true,
        outputPath: outZip,
      }),
    /single-target/,
  );
  assert.throws(
    () =>
      validateExportDesignInput({
        format: "html",
        outputPath: outHtml,
        contentsOnly: true,
      }),
    /does not support: contentsOnly/,
  );
  assert.throws(
    () =>
      validateExportDesignInput({
        format: "jpeg",
        outputPath: outJpg,
        transparent: true,
      }),
    /jpeg/,
  );
  assert.deepEqual(
    validateExportDesignInput({
      format: "png",
      outputPath: outPng,
      scales: [1, 2],
    }),
    {
      mode: "multiScale",
      outputPaths: [outPng, path.join(path.dirname(outPng), "out@2x.png")],
    },
  );
  assert.deepEqual(
    validateExportDesignInput({
      items: [{ componentUuid: "p1" }, { componentUuid: "p2" }],
      mergePdf: true,
      outputPath: outPdf,
    }),
    { mode: "mergePdf", outputPaths: [outPdf] },
  );
  assert.deepEqual(
    validateExportDesignInput({
      items: [
        { componentUuid: "p1", format: "png" },
        { componentUuid: "p2", format: "svg" },
      ],
      zip: true,
      outputPath: outZip,
    }),
    { mode: "zip", outputPaths: [outZip] },
  );
});

test("buildLayerItem separates artboard viewport size from scale constraint", () => {
  const artboard = buildLayerItem(
    { componentUuid: "p1", width: 375, height: 812, format: "pdf", transparent: true },
    {},
    "pdf",
    0,
  );
  assert.deepEqual(artboard.constraint, { type: "scale", value: 1 });
  assert.equal(artboard.viewportWidth, 375);
  assert.equal(artboard.viewportHeight, 812);
  assert.equal(artboard.transparent, true);
  assert.equal(artboard.contentsOnly, false);

  const scaledArtboard = buildLayerItem(
    { componentUuid: "p1", width: 375, height: 812, format: "png" },
    {},
    "png",
    0,
    2,
  );
  assert.deepEqual(scaledArtboard.constraint, { type: "scale", value: 2 });
  assert.equal(scaledArtboard.viewportWidth, 375);

  const element = buildLayerItem(
    { elementUuid: "e1", width: 200, format: "png" },
    {},
    "png",
    0,
  );
  assert.deepEqual(element.constraint, { type: "width", value: 200 });
  assert.equal(element.viewportWidth, undefined);
});

test("assertOutputsAvailable blocks overwrite before rendering and scaleOutputPath formats labels", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "plasmic-mcp-export-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const existing = path.join(dir, "card@2x.png");
  const missing = path.join(dir, "card.png");
  await fs.writeFile(existing, "already-here");

  await assert.rejects(
    assertOutputsAvailable([missing, existing], false),
    (err) => err.code === "EEXIST",
  );
  await assert.doesNotReject(assertOutputsAvailable([missing, existing], true));
  assert.equal(scaleOutputPath(missing, 1, true), missing);
  assert.equal(scaleOutputPath(missing, 1.5, true), path.join(dir, "card@1.5x.png"));
});

test("measureSvgSize extracts pixel dimensions from width/height or viewBox", () => {
  assert.deepEqual(measureSvgSize('<svg width="48" height="32"></svg>'), {
    width: 48,
    height: 32,
  });
  assert.deepEqual(measureSvgSize('<svg viewBox="0 0 120 60"></svg>'), {
    width: 120,
    height: 60,
  });
  assert.deepEqual(measureSvgSize("<svg></svg>", 24, 24), {
    width: 24,
    height: 24,
  });
});
