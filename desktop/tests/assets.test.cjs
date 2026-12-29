const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { createAssetHandler } = require("../src/asset-handler.cjs");
const config = require("../desktop.config.json");
let root, handler;
const remote = [];
before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "desktop-assets-test-"));
  await fs.mkdir(path.join(root, "static"));
  await fs.writeFile(
    path.join(root, "index.html"),
    "<html>local studio</html>",
  );
  await fs.writeFile(
    path.join(root, "static", "antd6.js"),
    "window.antd6 = true;",
  );
  await fs.writeFile(
    path.join(root, "editor.worker.js"),
    "self.onmessage = () => {};",
  );
  handler = createAssetHandler({
    root,
    ...config,
    remoteFetch: async (request) => {
      remote.push({
        url: request.url,
        method: request.method,
        headers: request.headers,
        body: await request.text(),
      });
      return new Response('{"status":true}', {
        headers: { "Content-Type": "application/json" },
      });
    },
  });
});
after(() => fs.rm(root, { recursive: true, force: true }));
test("canvas host variants share only matching scripts and retain both local URLs", async () => {
  const { prepareCanvasPackages } = await import("../scripts/prepare-canvas-packages.mjs");
  const directory = path.join(root, "static/canvas-packages/build");
  await fs.mkdir(directory, { recursive: true });
  const original = {};
  for (const revision of ["abc", "def"]) {
    const license = `equal.${revision}.js.LICENSE.txt`;
    original[license] = "License text";
    for (const variant of ["equal", "equal-v2"]) {
      const name = `${variant}.${revision}.js`;
      original[name] = `/*! For license information please see ${license} */\nrun();\n//# sourceMappingURL=${name}.map\n`;
    }
  }
  original["different.abc.js"] = "run();\n//# sourceMappingURL=x.map\nfirst();";
  original["different-v2.abc.js"] = "run();\n//# sourceMappingURL=x.map\nsecond();";
  for (const [name, content] of Object.entries(original)) {
    await fs.writeFile(path.join(directory, name), content);
  }
  await prepareCanvasPackages(directory);
  const aliases = JSON.parse(await fs.readFile(path.join(directory, "aliases.json"), "utf8"));
  const script = aliases["equal.abc.js"], license = aliases["equal.abc.js.LICENSE.txt"];
  assert.equal(script, aliases["equal-v2.def.js"]);
  assert.equal(license, aliases["equal.def.js.LICENSE.txt"]);
  assert.notEqual(aliases["different.abc.js"], aliases["different-v2.abc.js"]);
  await assert.rejects(fs.access(path.join(directory, "equal.abc.js")), { code: "ENOENT" });
  for (const origin of [config.canvasOrigin, config.studioOrigin]) {
    for (const name of [...Object.keys(original), license]) {
      const url = origin + "/static/canvas-packages/build/" + name + "?v=1";
      const body = aliases[name] === script ? `/*! For license information please see ${license} */\nrun();\n`
        : name.endsWith(".txt") ? "License text" : original[name];
      for (const method of ["GET", "HEAD"]) {
        const response = await handler(new Request(url, { method }));
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("X-Plasmic-Desktop-Asset"), "local");
        assert.equal(response.headers.get("Content-Length"), String(Buffer.byteLength(body)));
        assert.equal(await response.text(), method === "GET" ? body : "");
      }
    }
    const missing = await handler(new Request(origin + "/static/canvas-packages/build/equal-v2.missing.js"));
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get("X-Plasmic-Desktop-Asset"), "local");
  }
});
test("desktop drops external trailing source-map directives and preserves inline maps", async () => {
  const { stripSourceMap } = await import("../scripts/prepare-canvas-packages.mjs");
  assert.equal(stripSourceMap("a {}\n/*# sourceMappingURL=a.css.map */"), "a {}\n");
  const inline = "f();\n//# sourceMappingURL=data:application/json;base64,abc";
  assert.equal(stripSourceMap(inline), inline);
});
test("Studio navigation and refresh use local index without a network fallback", async () => {
  const count = remote.length;
  for (const pathname of [
    "/",
    "/login?continueTo=%2F",
    "/projects/project-123",
  ]) {
    const response = await handler(new Request(config.studioOrigin + pathname));
    assert.equal(response.headers.get("X-Plasmic-Desktop-Asset"), "local");
    assert.match(await response.text(), /local studio/);
  }
  assert.equal(remote.length, count);
});
test("update UI is injected and served locally without fetching NAS static assets", async () => {
  const page = path.join(root, "updates-page");
  await fs.mkdir(page);
  await fs.writeFile(
    path.join(page, "index.html"),
    "<html><head></head><body></body></html>",
  );
  await fs.mkdir(path.join(page, "static"));
  for (const name of ["studio.html", "studio.abc123.html", "custom.html"]) {
    await fs.writeFile(path.join(page, "static", name), "<html><head></head><body>editor</body></html>");
  }
  await fs.writeFile(
    path.join(page, "static/host.html"),
    "<html><head></head><body>canvas</body></html>",
  );
  const rendererI18nPath = path.join(page, "renderer-i18n.js");
  await fs.writeFile(rendererI18nPath, "window.desktopUiI18n = {};");
  const updateUiPath = path.join(page, "update-ui.js");
  await fs.writeFile(updateUiPath, "window.updateUiLoaded = true;");
  const updateDialogPath = path.join(page, "update-dialog.js");
  await fs.writeFile(updateDialogPath, "window.updateDialogLoaded = true;");
  const authPagePath = path.join(page, "login.html");
  await fs.writeFile(
    authPagePath,
    "<html><head></head><body>Sign in</body></html>",
  );
  const pageHandler = createAssetHandler({
    root: page,
    ...config,
    updateUiPath,
    updateDialogPath,
    rendererI18nPath,
    authPagePath,
    remoteFetch: () => {
      throw new Error("Unexpected network request");
    },
  });
  const response = await pageHandler(
    new Request(config.studioOrigin + "/projects/123"),
  );
  const studioHtml = await response.text();
  assert.match(
    studioHtml,
    /script defer src="https:\/\/plasmic-studio.shiguanglab.com\/static\/desktop\/update-ui.js"/,
  );
  assert.match(studioHtml, /static\/desktop\/update-dialog.js/);
  assert.doesNotMatch(studioHtml, /presentation-ui.js/);
  assert.equal((studioHtml.match(/renderer-i18n.js/g) || []).length, 1);
  assert.ok(
    studioHtml.indexOf("renderer-i18n.js") <
      studioHtml.indexOf("update-dialog.js"),
  );
  const login = await pageHandler(
    new Request(config.studioOrigin + "/desktop/unified-login"),
  );
  assert.match(await login.text(), /static\/desktop\/update-dialog.js/);
  const canvas = await pageHandler(
    new Request(config.canvasOrigin + "/static/host.html"),
  );
  const canvasHtml = await canvas.text();
  assert.match(canvasHtml, /static\/desktop\/update-ui.js/);
  assert.doesNotMatch(canvasHtml, /presentation-ui.js/);
  assert.equal((canvasHtml.match(/renderer-i18n.js/g) || []).length, 1);
  assert.doesNotMatch(
    canvasHtml,
    /update-dialog.js/,
    "Only the trusted main document owns the dialog",
  );
  assert.match(
    canvasHtml,
    /data-studio-origin="https:\/\/plasmic-studio.shiguanglab.com"/,
  );
  assert.match(
    canvasHtml,
    /data-canvas-origin="https:\/\/plasmic-canvas.shiguanglab.com"/,
  );
  for (const name of ["studio.html", "studio.abc123.html"]) {
    const direct = await pageHandler(new Request(config.canvasOrigin + "/static/" + name));
    const html = await direct.text();
    assert.equal((html.match(/renderer-i18n.js/g) || []).length, 1);
    assert.equal((html.match(/update-ui.js/g) || []).length, 1);
    assert.doesNotMatch(html, /update-dialog.js/, "The main window owns the update dialog");
  }
  const custom = await pageHandler(new Request(config.canvasOrigin + "/static/custom.html"));
  assert.doesNotMatch(await custom.text(), /update-ui.js/);
  const script = await pageHandler(
    new Request(config.studioOrigin + "/static/desktop/update-ui.js"),
  );
  assert.match(script.headers.get("Content-Type"), /javascript/);
  assert.equal(await script.text(), "window.updateUiLoaded = true;");
  const localeScript = await pageHandler(
    new Request(config.studioOrigin + "/static/desktop/renderer-i18n.js"),
  );
  assert.equal(await localeScript.text(), "window.desktopUiI18n = {};");
  const dialogScript = await pageHandler(
    new Request(config.studioOrigin + "/static/desktop/update-dialog.js"),
  );
  assert.equal(await dialogScript.text(), "window.updateDialogLoaded = true;");
});
test("Canvas scripts and Monaco workers are local with executable MIME types", async () => {
  for (const url of [
    config.canvasOrigin + "/static/antd6.js?v=1",
    config.studioOrigin + "/editor.worker.js",
  ]) {
    const response = await handler(new Request(url));
    assert.equal(response.status, 200);
    assert.match(response.headers.get("Content-Type"), /javascript/);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
  }
});
test("Missing assets return 404 and never fetch remotely", async () => {
  const count = remote.length;
  for (const pathname of ["/static/missing.js", "/missing.worker.js"]) {
    assert.equal(
      (await handler(new Request(config.studioOrigin + pathname))).status,
      404,
    );
  }
  assert.equal(
    (await handler(new Request(config.canvasOrigin + "/projects/123"))).status,
    404,
  );
  assert.equal(remote.length, count);
});
test("API requests preserve POST body, origin and shared-cookie headers", async () => {
  const response = await handler(
    new Request(config.studioOrigin + "/api/v1/settings/preferences", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: config.studioOrigin,
        Cookie: "__Secure-sg_session=test",
      },
      body: '{"extraData":"{}"}',
    }),
  );
  assert.equal(response.status, 200);
  const request = remote.at(-1);
  assert.equal(request.method, "POST");
  assert.equal(request.headers.get("Origin"), config.studioOrigin);
  assert.equal(request.headers.get("Cookie"), "__Secure-sg_session=test");
  assert.equal(JSON.parse(request.body).extraData, "{}");
});
test("User uploads, health and external resources remain remote", async () => {
  for (const url of [
    config.studioOrigin + "/assets/abcd.png",
    config.studioOrigin + "/healthcheck",
    "https://example.com/image.png",
  ]) {
    await handler(new Request(url));
    assert.equal(remote.at(-1).url, url);
  }
});
test("Encoded traversal and malformed paths cannot read outside renderer", async () => {
  for (const pathname of [
    "/%2e%2e%2fpackage.json",
    "/%5c..%5cpackage.json",
    "/%00",
    "/%zz",
  ]) {
    assert.ok(
      [400, 403].includes(
        (await handler(new Request(config.studioOrigin + pathname))).status,
      ),
    );
  }
});
test("HEAD returns content metadata without a body; static writes are rejected", async () => {
  const response = await handler(
    new Request(config.canvasOrigin + "/static/antd6.js", { method: "HEAD" }),
  );
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "");
  assert.ok(Number(response.headers.get("Content-Length")) > 0);
  assert.equal(
    (
      await handler(
        new Request(config.studioOrigin + "/static/antd6.js", {
          method: "POST",
        }),
      )
    ).status,
    405,
  );
});

test("The packaged editor bridge is injected and served locally, including HEAD metadata", async () => {
  const index = path.join(root, "index.html");
  const original = await fs.readFile(index);
  await fs.writeFile(
    index,
    "<html><head></head><body>local studio</body></html>",
  );
  const bridgePath = path.resolve(__dirname, "../src/editor-bridge.js");
  const bridged = createAssetHandler({
    root,
    ...config,
    bridgePath,
    remoteFetch: () => assert.fail("Bridge must be local"),
  });
  try {
    const response = await bridged(
      new Request(config.studioOrigin + "/projects/test"),
    );
    const html = await response.text();
    assert.match(
      html,
      /<script defer src="https:\/\/plasmic-studio.shiguanglab.com\/static\/desktop\/editor-bridge.js"><\/script><\/head>/,
    );
    const head = await bridged(
      new Request(config.studioOrigin + "/", { method: "HEAD" }),
    );
    assert.equal(
      Number(head.headers.get("Content-Length")),
      Buffer.byteLength(html),
    );
    assert.equal(await head.text(), "");
    const bridge = await bridged(
      new Request(config.studioOrigin + "/static/desktop/editor-bridge.js"),
    );
    assert.equal(bridge.headers.get("X-Plasmic-Desktop-Asset"), "local");
    assert.match(await bridge.text(), /PLASMIC_AI_TOOLS/);
  } finally {
    await fs.writeFile(index, original);
  }
});

test("Project requests reuse bundled Google font faces; other families remain remote", async () => {
  let fetched = 0;
  const bundledFontCss =
    "@font-face {font-family: 'Roboto'; font-weight: 400; src: url(https://plasmic-studio.shiguanglab.com/static/desktop-fonts/roboto.ttf);} @font-face {font-family: 'Inter'; font-weight: 400; src: url(https://plasmic-studio.shiguanglab.com/static/desktop-fonts/inter.ttf);}";
  const fonts = createAssetHandler({
    root,
    ...config,
    bundledFontCss,
    remoteFetch: () => {
      fetched++;
      return new Response("remote");
    },
  });
  const response = await fonts(
    new Request(
      "https://fonts.googleapis.com/css?family=Roboto:regular,700&subset=latin",
    ),
  );
  assert.equal(response.headers.get("X-Plasmic-Desktop-Asset"), "local");
  assert.match(await response.text(), /roboto.ttf/);
  const lowercase = await fonts(
    new Request("https://fonts.googleapis.com/css2?family=roboto@400"),
  );
  assert.equal(lowercase.headers.get("X-Plasmic-Desktop-Asset"), "local");
  assert.match(await lowercase.text(), /roboto.ttf/);
  assert.equal(fetched, 0);
  await fonts(
    new Request("https://fonts.googleapis.com/css2?family=Unbundled+Font"),
  );
  assert.equal(fetched, 1);
});

test("Unified login intermediate page is bundled and never goes to the NAS or SPA", async () => {
  const auth = createAssetHandler({
    root,
    ...config,
    authPagePath: path.resolve(__dirname, "../src/unified-login.html"),
    remoteFetch: () => assert.fail("Login UI must be local"),
  });
  const response = await auth(
    new Request(config.studioOrigin + "/desktop/unified-login"),
  );
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.match(await response.text(), /Continue your projects and pages/);
  for (const theme of ["dark", "light"]) {
    const image = await auth(
      new Request(
        config.studioOrigin + "/static/desktop/login-canvas-" + theme + ".png",
      ),
    );
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("Content-Type"), "image/png");
    assert.equal(image.headers.get("X-Plasmic-Desktop-Asset"), "local");
    assert((await image.arrayBuffer()).byteLength > 0);
  }
});
test("managed library requests preserve exact remote versions and never use bundled registrations", async () => {
  const requests = [];
  const assets = createAssetHandler({
    root,
    ...config,
    remoteFetch: request => { requests.push(request.url); return new Response("remote"); },
  });
  for (const suffix of ["", "?version=1.0.0&pkgId=library", "?version=2.0.0&pkgId=library"]) {
    const url = config.studioOrigin + "/api/v1/hostless-libraries/antd6/canvas" + suffix;
    const response = await assets(new Request(url));
    assert.equal(await response.text(), "remote");
    assert.equal(requests.at(-1), url);
    assert.equal(response.headers.get("X-Plasmic-Desktop-Asset"), null);
  }
});
test("bundleStudioFonts bundles built-in canvas fonts, metric fallbacks, and embeds the manifest", async () => {
  const { bundleStudioFonts } = await import(
    pathToFileURL(path.resolve(__dirname, "../../scripts/bundle-studio-fonts.mjs")).href
  );
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "plasmic-fonts-"));
  try {
    await fs.writeFile(
      path.join(temp, "index.html"),
      '<link href="https://fonts.googleapis.com/css2?family=Inter&display=swap" rel="stylesheet">',
    );
    await fs.writeFile(
      path.join(temp, "snapshot.js"),
      'const RAW="__PLASMIC_BUNDLED_FONTS__";',
    );
    await bundleStudioFonts(temp, "http://plasmic-origin.invalid", {
      download: (url) => {
        if (url.startsWith("https://fonts.googleapis.com/")) {
          const family = new URL(url).searchParams.get("family")?.split(":")[0] ?? "Font";
          return Buffer.from(
            `@font-face { font-family: '${family}'; font-weight: 400; src: url(https://fonts.gstatic.com/s/${encodeURIComponent(family)}/regular.woff2) format('woff2'); }`,
          );
        }
        return Buffer.from(`asset:${url}`);
      },
    });
    const manifest = JSON.parse(
      await fs.readFile(path.join(temp, "static/desktop-fonts/manifest.json"), "utf8"),
    );
    assert.ok(manifest.families.Inter);
    assert.ok(manifest.families.Roboto);
    assert.ok(manifest.families.Arimo);
    assert.equal(manifest.fallbacks.Arial, "aliases/arial.css");
    const arialCss = await fs.readFile(
      path.join(temp, "static/desktop-fonts/aliases/arial.css"),
      "utf8",
    );
    assert.match(arialCss, /font-family: 'Arial'/);
    assert.match(arialCss, /src: local\('Arial'\), url\(http:\/\/plasmic-origin\.invalid\/static\/desktop-fonts\//);
    const snapshotJs = await fs.readFile(path.join(temp, "snapshot.js"), "utf8");
    assert.ok(!snapshotJs.includes("__PLASMIC_BUNDLED_FONTS__"));
    const encoded = snapshotJs.match(/const RAW="([^"]+)"/)?.[1];
    assert.deepEqual(
      JSON.parse(Buffer.from(encoded, "base64").toString("utf8")),
      manifest,
    );
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test("hashed sub, live-frame, react-web, and canvas CSS runtime bundles are served with cache headers", async () => {
  const dirs = [
    ["static/sub/build", "client.abc123.js", "public, max-age=3600"],
    ["static/sub/build", "client-lite.abc123.js", "public, max-age=3600"],
    ["static/live-frame/build", "client.abc123.js", "public, max-age=3600"],
    ["static/react-web-bundle/build", "client.abc123.js", "public, max-age=3600"],
    ["static/styles/canvas", "canvas.abc123.css", "public, max-age=3600"],
  ];
  for (const [dir, file, expected] of dirs) {
    await fs.mkdir(path.join(root, dir), { recursive: true });
    await fs.writeFile(path.join(root, dir, file), "/*bundle*/");
    const response = await handler(new Request(`${config.canvasOrigin}/${dir}/${file}`));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), expected, `${dir}/${file}`);
  }
});

test("prepareCanvasPackages hashes json assets (excluding aliases.json) and asset-handler caches them", async () => {
  const { prepareCanvasPackages } = await import("../scripts/prepare-canvas-packages.mjs");
  const dir = path.join(root, "static/canvas-packages/build");
  await fs.mkdir(dir, { recursive: true });
  const data = JSON.stringify({ PlusOutlined: ["plus", "outlined", { tag: "svg" }] });
  await fs.writeFile(path.join(dir, "antd-icons-data.abc.json"), data);
  await prepareCanvasPackages(dir);
  const aliases = JSON.parse(await fs.readFile(path.join(dir, "aliases.json"), "utf8"));
  assert.match(aliases["antd-icons-data.abc.json"], /^[a-f0-9]{64}\.json$/);
  assert.equal(Object.hasOwn(aliases, "aliases.json"), false);
  const freshHandler = createAssetHandler({
    root,
    ...config,
    remoteFetch: () => assert.fail("JSON asset must be local"),
  });
  const response = await freshHandler(
    new Request(`${config.canvasOrigin}/static/canvas-packages/build/antd-icons-data.abc.json`),
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "application/json");
  assert.equal(response.headers.get("Cache-Control"), "public, max-age=3600");
  assert.equal(await response.text(), data);
});
