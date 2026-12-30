const fs = require("node:fs/promises");
const path = require("node:path");
const { getExportHtml, parseExportHtmlToken } = require("./export-html-store.cjs");
const {
  SCRIPT_CACHE_PREFIX,
  getScriptCache,
  parseScriptCacheRequest,
} = require("./script-cache-store.cjs");

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
};

function createAssetHandler({
  root,
  studioOrigin,
  canvasOrigin,
  remoteFetch,
  bridgePath,
  authPagePath,
  updateUiPath,
  updateDialogPath,
  mcpGuideUiPath,
  rendererI18nPath,
  bundledFontCss = "",
}) {
  root = path.resolve(root);
  const canvasPackages = path.join(root, "static", "canvas-packages", "build");
  let canvasAliases;
  const smallAssetCache = new Map();
  const MAX_SMALL_CACHE_BYTES = 1024 * 1024;
  const MAX_SMALL_CACHE_ENTRIES = 64;
  async function readSmallAsset(file, transform, variant = "") {
    const stat = await fs.stat(file);
    if (stat.size > MAX_SMALL_CACHE_BYTES) {
      const data = await fs.readFile(file);
      return transform ? transform(data) : data;
    }
    const cacheKey = variant ? `${file}\0${variant}` : file;
    const cached = smallAssetCache.get(cacheKey);
    if (
      cached &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.size === stat.size
    ) {
      smallAssetCache.delete(cacheKey);
      smallAssetCache.set(cacheKey, cached);
      return cached.data;
    }
    const raw = await fs.readFile(file);
    const data = transform ? transform(raw) : raw;
    if (smallAssetCache.has(cacheKey)) {
      smallAssetCache.delete(cacheKey);
    } else if (smallAssetCache.size >= MAX_SMALL_CACHE_ENTRIES) {
      const oldest = smallAssetCache.keys().next().value;
      if (oldest !== undefined) smallAssetCache.delete(oldest);
    }
    smallAssetCache.set(cacheKey, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      data,
    });
    return data;
  }
  return async function handle(request) {
    const url = new URL(request.url);
    const cors = { "Access-Control-Allow-Origin": "*" };
    if (
      url.origin === "https://fonts.googleapis.com" &&
      ["/css", "/css2"].includes(url.pathname)
    ) {
      const families = url.searchParams
        .getAll("family")
        .flatMap((value) => value.split("|"))
        .map((value) => value.split(/[:@]/)[0].trim().toLowerCase())
        .filter(Boolean);
      const faceFamily = (face) =>
        face.match(/font-family:\s*['"]([^'"]+)['"]/)?.[1]?.toLowerCase();
      const faces = bundledFontCss.match(/@font-face\s*\{[^}]+\}/g) || [];
      const available = new Set(faces.map(faceFamily).filter(Boolean));
      if (
        families.length &&
        families.every((family) => available.has(family))
      ) {
        const css = faces
          .filter((face) => families.includes(faceFamily(face)))
          .join("\n");
        return new Response(request.method === "HEAD" ? null : css, {
          headers: {
            "Content-Type": "text/css; charset=utf-8",
            "Content-Length": String(Buffer.byteLength(css)),
            "Access-Control-Allow-Origin": "*",
            "X-Plasmic-Desktop-Asset": "local",
          },
        });
      }
    }
    const studio = url.origin === studioOrigin;
    if (studio && authPagePath && url.pathname === "/desktop/unified-login") {
      const html = await fs.readFile(authPagePath, "utf8");
      return new Response(
        request.method === "HEAD" ? null : injectUpdateDialog(html),
        {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Plasmic-Desktop-Asset": "local",
          },
        },
      );
    }
    const canvas = url.origin === canvasOrigin;
    if (canvas && url.pathname.startsWith(SCRIPT_CACHE_PREFIX)) {
      if (!["GET", "HEAD"].includes(request.method)) {
        return new Response("Method not allowed", { status: 405 });
      }
      const digest = parseScriptCacheRequest(url.pathname);
      const script = digest ? getScriptCache(digest) : undefined;
      if (!script) {
        return new Response("Script cache entry not found", {
          status: 404,
        });
      }
      return new Response(request.method === "HEAD" ? null : script, {
        headers: {
          "Content-Type": "application/javascript; charset=utf-8",
          "Content-Length": String(script.byteLength),
          "Cache-Control": "private, max-age=3600",
          "X-Plasmic-Desktop-Asset": "local-script-cache",
        },
      });
    }
    if (studio || canvas) {
      const exportToken = parseExportHtmlToken(url.pathname);
      if (exportToken) {
        if (!["GET", "HEAD"].includes(request.method)) {
          return new Response("Method not allowed", { status: 405 });
        }
        const html = getExportHtml(exportToken);
        if (html === undefined) {
          return new Response("Export snapshot not found", { status: 404 });
        }
        return new Response(request.method === "HEAD" ? null : html, {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Length": String(Buffer.byteLength(html)),
            "Cache-Control": "no-store",
            "X-Plasmic-Desktop-Asset": "local",
          },
        });
      }
    }
    // Preserve the original HTTPS origin, cookies and API request body. WebSockets
    // use Chromium's network stack directly and retain the NAS URL as well.
    if (
      (!studio && !canvas) ||
      (studio &&
        (url.pathname === "/api" ||
          url.pathname.startsWith("/api/") ||
          url.pathname === "/healthcheck" ||
          url.pathname.startsWith("/assets/")))
    ) {
      return remoteFetch(request);
    }
    if (!["GET", "HEAD"].includes(request.method)) {
      return new Response("Method not allowed", { status: 405 });
    }
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return new Response("Invalid path", { status: 400 });
    }
    if (pathname.includes("\\") || pathname.includes("\0")) {
      return new Response("Invalid path", { status: 400 });
    }
    if (
      studio &&
      authPagePath &&
      /^\/static\/desktop\/login-canvas-(dark|light)\.png$/.test(pathname)
    ) {
      return fileResponse(
        path.join(
          path.dirname(authPagePath),
          "images",
          path.basename(pathname),
        ),
      );
    }
    if (bridgePath && pathname === "/static/desktop/editor-bridge.js") {
      return fileResponse(bridgePath);
    }
    if (rendererI18nPath && pathname === "/static/desktop/renderer-i18n.js") {
      return fileResponse(rendererI18nPath);
    }
    if (updateUiPath && pathname === "/static/desktop/update-ui.js") {
      return fileResponse(updateUiPath);
    }
    if (
      mcpGuideUiPath &&
      studio &&
      pathname === "/static/desktop/mcp-guide-ui.js"
    ) {
      return fileResponse(mcpGuideUiPath);
    }
    if (
      updateDialogPath &&
      studio &&
      pathname === "/static/desktop/update-dialog.js"
    ) {
      return fileResponse(updateDialogPath);
    }
    const target = path.resolve(root, "." + pathname);
    if (target !== root && !target.startsWith(root + path.sep)) {
      return new Response("Forbidden", { status: 403 });
    }
    function injectUpdateDialog(html) {
      if (rendererI18nPath && !html.includes("renderer-i18n.js"))
        html = html.replace(
          "</head>",
          `<script defer src="${studioOrigin}/static/desktop/renderer-i18n.js"></script></head>`,
        );
      if (!html.includes("reference-browser-ui.js"))
        html = html.replace(
          "</head>",
          `<script defer src="${studioOrigin}/reference-browser-ui.js"></script></head>`,
        );
      return updateDialogPath
        ? html.replace(
            "</head>",
            `<script defer src="${studioOrigin}/static/desktop/update-dialog.js"></script></head>`,
          )
        : html;
    }
    async function fileResponse(file, { cacheControl = "no-cache" } = {}) {
      const injectDialog = studio && file === path.join(root, "index.html");
      const injectMcpGuideUi =
        mcpGuideUiPath && studio && file === path.join(root, "index.html");
      const injectBridge = bridgePath && path.basename(file) === "index.html";
      const injectUpdateUi =
        updateUiPath &&
        ([
          path.join(root, "index.html"),
          path.join(root, "static/host.html"),
        ].includes(file) ||
          (url.origin === canvasOrigin &&
            path.dirname(file) === path.join(root, "static") &&
            /^studio(?:\.[\w-]+)?\.html$/.test(path.basename(file))));
      const needsTransform =
        injectDialog || injectMcpGuideUi || injectBridge || injectUpdateUi;
      const transform = needsTransform
        ? (raw) => {
            let html = raw.toString();
            if (injectDialog) {
              html = injectUpdateDialog(html);
            }
            if (injectBridge) {
              html = html.replace(
                "</head>",
                `<script defer src="${studioOrigin}/static/desktop/editor-bridge.js"></script></head>`,
              );
            }
            if (injectUpdateUi) {
              html = html.replace(
                "</head>",
                `${!studio && rendererI18nPath ? `<script defer src="${studioOrigin}/static/desktop/renderer-i18n.js"></script>` : ""}<script defer src="${studioOrigin}/static/desktop/update-ui.js" data-studio-origin="${studioOrigin}" data-canvas-origin="${canvasOrigin}"></script></head>`,
              );
            }
            if (injectMcpGuideUi) {
              html = html.replace(
                "</head>",
                `<script defer src="${studioOrigin}/static/desktop/mcp-guide-ui.js"></script></head>`,
              );
            }
            return Buffer.from(html);
          }
        : undefined;
      const data = await readSmallAsset(
        file,
        transform,
        needsTransform
          ? `${injectDialog ? 1 : 0}${injectMcpGuideUi ? 1 : 0}${injectBridge ? 1 : 0}${injectUpdateUi ? (studio ? 2 : 1) : 0}`
          : "",
      );
      return new Response(request.method === "HEAD" ? null : data, {
        headers: {
          ...cors,
          "Content-Type":
            mimeTypes[path.extname(file)] || "application/octet-stream",
          "Content-Length": String(data.length),
          "Cache-Control": cacheControl,
          "X-Plasmic-Desktop-Asset": "local",
        },
      });
    }
    try {
      const isHashedRuntimeBundle =
        (path.dirname(target) === path.join(root, "static", "react-web-bundle", "build") &&
          /\.[a-f0-9]{6,}\.js$/.test(target)) ||
        (path.dirname(target) === path.join(root, "static", "sub", "build") &&
          /\.[a-f0-9]{6,}\.js$/.test(target)) ||
        (path.dirname(target) === path.join(root, "static", "live-frame", "build") &&
          /\.[a-f0-9]{6,}\.js$/.test(target)) ||
        (path.dirname(target) === path.join(root, "static", "styles", "canvas") &&
          /\.[a-f0-9]{6,}\.css$/.test(target));
      if (path.dirname(target) === canvasPackages && /\.(js|txt|json)$/.test(target)) {
        canvasAliases ??= fs.readFile(path.join(canvasPackages, "aliases.json"), "utf8")
          .then(JSON.parse, (error) => {
            if (error.code === "ENOENT") return {};
            throw error;
          });
        const aliases = await canvasAliases;
        const name = path.basename(target);
        if (Object.hasOwn(aliases, name)) {
          const resolved = aliases[name];
          const isImmutable = /^[a-f0-9]{64}\.(js|json|txt)$/.test(resolved);
          return await fileResponse(path.join(canvasPackages, resolved), {
            cacheControl: isImmutable
              ? "public, max-age=3600"
              : "no-cache",
          });
        }
      }
      return await fileResponse(target, {
        cacheControl: isHashedRuntimeBundle
          ? "public, max-age=3600"
          : "no-cache",
      });
    } catch (error) {
      if (!["ENOENT", "EISDIR", "ENOTDIR"].includes(error.code)) {
        throw error;
      }
      // Missing assets must never fall back to the network or to index.html.
      if (
        !studio ||
        pathname.startsWith("/static/") ||
        path.extname(pathname)
      ) {
        return new Response("Bundled asset not found", {
          status: 404,
          headers: { ...cors, "X-Plasmic-Desktop-Asset": "local" },
        });
      }
      return fileResponse(path.join(root, "index.html"));
    }
  };
}
module.exports = { createAssetHandler };
