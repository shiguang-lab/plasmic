const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { EventEmitter } = require("node:events");
const sharp = require("sharp");

const {
  setExportHtmlProtocolEnabled,
  registerExportHtml,
  deleteExportHtml,
  exportHtmlPath,
} = require("../src/export-html-store.cjs");
const { createAssetHandler } = require("../src/asset-handler.cjs");
const { exportAssets } = require("../src/export-assets.cjs");
const { readLayout } = require("../src/layout-read.cjs");

test("asset-handler serves in-memory export HTML snapshots and removes them cleanly", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "plasmic-export-html-"));
  try {
    const handler = createAssetHandler({
      root: dir,
      studioOrigin: "https://studio.example",
      canvasOrigin: "https://canvas.example",
      remoteFetch: async () => new Response("remote", { status: 404 }),
    });
    const bigHtml = "<!doctype html><html><body>" + "x".repeat(3_000_000) + "</body></html>";
    const token = registerExportHtml(bigHtml);
    const url = `https://canvas.example${exportHtmlPath(token)}`;
    const response = await handler(new Request(url));
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/html/);
    assert.equal((await response.text()).length, bigHtml.length);
    deleteExportHtml(token);
    const gone = await handler(new Request(url));
    assert.equal(gone.status, 404);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("layout-read treats loaded:null CSS background images as non-failing while flagging loaded:false", () => {
  const result = readLayout(
    {
      frameUuid: "f1",
      width: 390,
      height: 844,
      elements: [],
      images: [
        { elementUuid: "bg1", sourceKind: "background", src: "https://studio.example/a.png", loaded: null },
        { elementUuid: "img1", sourceKind: "img", src: "https://studio.example/b.png", loaded: false },
      ],
    },
    { view: "summary" },
  );
  assert.equal(result.counts.images, 2);
  assert.equal(result.counts.problems, 1);
  assert.equal(result.problems[0].elementUuid, "img1");
});

test("exportAssets preserves original bytes, rasterizes SVG at multiple scales, and respects upscale rules", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "plasmic-export-assets-"));
  try {
    const png16 = await sharp({
      create: { width: 16, height: 16, channels: 4, background: { r: 20, g: 120, b: 220, alpha: 0.8 } },
    })
      .png()
      .toBuffer();
    const pngUri = `data:image/png;base64,${png16.toString("base64")}`;
    const svgText = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><rect width="24" height="24" fill="#1677ff"/></svg>';
    const svgUri = `data:image/svg+xml;base64,${Buffer.from(svgText).toString("base64")}`;

    // 1. Original bytes preserved (including duplicate semantic names disambiguated).
    const orig = await exportAssets({
      assets: [
        { uuid: "aaa11111", cssVar: "--image-aaa11111", name: "Icon", type: "picture", width: 16, height: 16, dataUri: pngUri },
        { uuid: "bbb22222", cssVar: "--image-bbb22222", name: "Icon", type: "icon", width: 24, height: 24, dataUri: svgUri },
      ],
      input: { outputDir: dir, format: "original" },
      fetchFn: async () => { throw new Error("unexpected fetch"); },
    });
    assert.equal(orig.count, 2);
    assert.equal(orig.exported[0].converted, false);
    assert.equal(orig.exported[0].sha256, crypto.createHash("sha256").update(png16).digest("hex"));
    assert.deepEqual(await fs.readFile(orig.exported[0].path), png16);
    assert.equal(orig.exported[1].format, "svg");
    assert.equal(await fs.readFile(orig.exported[1].path, "utf8"), svgText);
    assert.notEqual(orig.exported[0].path, orig.exported[1].path);

    // 2. Reject raster -> SVG conversion.
    await assert.rejects(
      exportAssets({
        assets: [{ uuid: "aaa11111", cssVar: "--image-aaa11111", name: "Raster", type: "picture", width: 16, height: 16, dataUri: pngUri }],
        input: { outputPath: path.join(dir, "bad.svg"), format: "svg" },
        fetchFn: async () => { throw new Error("unexpected fetch"); },
      }),
      /Cannot convert a raster image asset to SVG/,
    );

    // 3. SVG -> PNG multi-scale export (true vector rasterization).
    const multiSvg = await exportAssets({
      assets: [{ uuid: "svg1", cssVar: "--image-svg1", name: "Badge", type: "icon", width: 24, height: 24, dataUri: svgUri }],
      input: { outputDir: path.join(dir, "svg-scales"), format: "png", scales: [1, 2, 4] },
      fetchFn: async () => { throw new Error("unexpected fetch"); },
    });
    assert.deepEqual(
      multiSvg.exported.map((e) => [path.basename(e.path), e.width, e.height]),
      [
        ["Badge.png", 24, 24],
        ["Badge@2x.png", 48, 48],
        ["Badge@4x.png", 96, 96],
      ],
    );

    // 4. Raster does not upscale unless allowUpscale: true.
    const noUpscale = await exportAssets({
      assets: [{ uuid: "r1", cssVar: "--image-r1", name: "Dot", type: "picture", width: 16, height: 16, dataUri: pngUri }],
      input: { outputPath: path.join(dir, "dot-no-up.png"), format: "png", scale: 3 },
      fetchFn: async () => { throw new Error("unexpected fetch"); },
    });
    assert.equal(noUpscale.exported[0].width, 16);
    assert.equal(noUpscale.exported[0].upscaled, false);

    const upscaled = await exportAssets({
      assets: [{ uuid: "r1", cssVar: "--image-r1", name: "Dot", type: "picture", width: 16, height: 16, dataUri: pngUri }],
      input: { outputPath: path.join(dir, "dot-up.webp"), format: "webp", scale: 2, allowUpscale: true, quality: 80 },
      fetchFn: async () => { throw new Error("unexpected fetch"); },
    });
    assert.equal(upscaled.exported[0].width, 32);
    assert.equal(upscaled.exported[0].upscaled, true);
    assert.equal(upscaled.exported[0].format, "webp");

    // 5. Reject overwrite when overwrite is false.
    await assert.rejects(
      exportAssets({
        assets: [{ uuid: "r1", cssVar: "--image-r1", name: "Dot", type: "picture", width: 16, height: 16, dataUri: pngUri }],
        input: { outputPath: path.join(dir, "dot-no-up.png"), format: "png" },
        fetchFn: async () => { throw new Error("unexpected fetch"); },
      }),
      /EEXIST/,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("canvas export uses in-memory protocol URL and CDP multi-scale transparent capture", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "plasmic-canvas-cdp-"));
  const originalLoad = Module._load;
  const loadedUrls = [];
  const cdpCalls = [];
  const samplePng = await sharp({
    create: { width: 20, height: 10, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } },
  })
    .png()
    .toBuffer();

  class MockPreview {
    constructor(options) {
      assert.equal(options.enableLargerThanScreen, true);
      const dbg = {
        attach() {},
        detach() {},
        async sendCommand(method, params) {
          cdpCalls.push({ method, params });
          if (method === "Page.captureScreenshot") {
            return { data: samplePng.toString("base64") };
          }
          return {};
        },
      };
      this.webContents = Object.assign(new EventEmitter(), {
        debugger: dbg,
        setWindowOpenHandler() {},
        executeJavaScript: async () => 900,
      });
    }
    async loadURL(url) {
      loadedUrls.push(url);
    }
    destroy() {}
  }

  try {
    Module._load = function (name, ...args) {
      return name === "electron"
        ? {
            app: { isPackaged: true },
            BrowserWindow: MockPreview,
            nativeImage: { createFromBuffer: () => ({ toPNG: () => samplePng, toJPEG: () => Buffer.from("jpg") }) },
          }
        : originalLoad.call(this, name, ...args);
    };
    delete require.cache[require.resolve("../src/canvas.cjs")];
    const { exportCanvas } = require("../src/canvas.cjs");
    setExportHtmlProtocolEnabled(true);

    const win = {
      webContents: {
        getURL: () => "https://studio.example/projects/p1",
        session: {},
        mainFrame: {
          framesInSubtree: [
            {
              url: "https://canvas.example/static/host.html#canvas=true",
              executeJavaScript: async (script) =>
                script.includes("snapshotDocument")
                  ? "<html><body>huge</body></html>"
                  : { ready: true, width: 11565, height: 6480, elements: [], images: [] },
            },
          ],
        },
      },
    };
    const out = await exportCanvas(win, {
      format: "webp",
      outputPath: path.join(dir, "slice.webp"),
      scales: [1, 2],
      width: 400,
      height: 200,
      transparent: true,
      quality: 85,
    });
    assert.ok(loadedUrls[0].startsWith("https://canvas.example/__desktop_export/"));
    assert.ok(cdpCalls.some((c) => c.method === "Emulation.setDefaultBackgroundColorOverride" && c.params.color?.a === 0));
    assert.equal(cdpCalls.filter((c) => c.method === "Page.captureScreenshot").length, 2);
    assert.equal(out.exports.length, 2);
    assert.equal(path.basename(out.exports[0].path), "slice.webp");
    assert.equal(path.basename(out.exports[1].path), "slice@2x.webp");
    assert.equal(out.exports[1].scale, 2);
    assert.equal(out.exports[1].transparent, true);
    assert.equal((await sharp(await fs.readFile(out.exports[0].path)).metadata()).format, "webp");
  } finally {
    setExportHtmlProtocolEnabled(false);
    Module._load = originalLoad;
    delete require.cache[require.resolve("../src/canvas.cjs")];
    await fs.rm(dir, { recursive: true, force: true });
  }
});
