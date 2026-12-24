const fs = require("node:fs/promises");
const path = require("node:path");
const { getExportHtml, parseExportHtmlToken } = require("./export-html-store.cjs");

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
  rendererI18nPath,
  bundledFontCss = "",
}) {
  root = path.resolve(root);
  const canvasPackages = path.join(root, "static", "canvas-packages", "build");
  let canvasAliases;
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
    async function fileResponse(file) {
      let data = await fs.readFile(file);
      if (studio && file === path.join(root, "index.html")) {
        data = Buffer.from(injectUpdateDialog(data.toString()));
      }
      if (bridgePath && path.basename(file) === "index.html") {
        data = Buffer.from(
          data
            .toString()
            .replace(
              "</head>",
              `<script defer src="${studioOrigin}/static/desktop/editor-bridge.js"></script></head>`,
            ),
        );
      }
      if (
        updateUiPath &&
        ([
          path.join(root, "index.html"),
          path.join(root, "static/host.html"),
        ].includes(file) ||
          (url.origin === canvasOrigin &&
            path.dirname(file) === path.join(root, "static") &&
            /^studio(?:\.[\w-]+)?\.html$/.test(path.basename(file))))
      ) {
        data = Buffer.from(
          data
            .toString()
            .replace(
              "</head>",
              `${!studio && rendererI18nPath ? `<script defer src="${studioOrigin}/static/desktop/renderer-i18n.js"></script>` : ""}<script defer src="${studioOrigin}/static/desktop/update-ui.js" data-studio-origin="${studioOrigin}" data-canvas-origin="${canvasOrigin}"></script></head>`,
            ),
        );
      }
      return new Response(request.method === "HEAD" ? null : data, {
        headers: {
          ...cors,
          "Content-Type":
            mimeTypes[path.extname(file)] || "application/octet-stream",
          "Content-Length": String(data.length),
          "Cache-Control": "no-cache",
          "X-Plasmic-Desktop-Asset": "local",
        },
      });
    }
    try {
      if (path.dirname(target) === canvasPackages && /\.(js|txt)$/.test(target)) {
        canvasAliases ??= fs.readFile(path.join(canvasPackages, "aliases.json"), "utf8")
          .then(JSON.parse, (error) => {
            if (error.code === "ENOENT") return {};
            throw error;
          });
        const aliases = await canvasAliases;
        const name = path.basename(target);
        if (Object.hasOwn(aliases, name)) return await fileResponse(path.join(canvasPackages, aliases[name]));
      }
      return await fileResponse(target);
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
          headers: cors,
        });
      }
      return fileResponse(path.join(root, "index.html"));
    }
  };
}
module.exports = { createAssetHandler };
