const { app, BrowserWindow, nativeImage } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");
const { abortable } = require("./abortable.cjs");
const { expandFullContent } = require("./canvas-full-content.cjs");
const {
  isExportHtmlProtocolEnabled,
  registerExportHtml,
  deleteExportHtml,
  exportHtmlPath,
} = require("./export-html-store.cjs");

// Read rendered DOM, never Studio's private model or user-supplied JavaScript.
async function inspectCanvas({ frameUuid, summaryOnly, imagesOnly } = {}) {
  if (frameUuid && (
    document.documentElement.getAttribute("data-plasmic-frame-uuid") !== frameUuid ||
    !document.documentElement.hasAttribute("data-plasmic-render-ready")
  )) {
    return { ready: false };
  }
  await Promise.race([
    document.fonts.ready,
    new Promise((resolve) => setTimeout(resolve, 5000)),
  ]);
  await Promise.race([
    new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    ),
    new Promise((resolve) => setTimeout(resolve, 100)),
  ]);
  const root = document.querySelector(".__wab_val_root") || document.body;
  const isVisible = (el) => {
    if (el.closest('[hidden],[data-plasmic-editor-only]')) return false;
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || style.opacity === "0") return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const isContent = (el) => !["SCRIPT", "STYLE", "LINK"].includes(el.tagName);
  const extractCssUrls = (value) => {
    if (!value || value === "none") return [];
    const urls = [];
    const re = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)/gi;
    let match;
    while ((match = re.exec(value)) !== null) {
      const raw = (match[1] ?? match[2] ?? match[3] ?? "").trim();
      if (!raw || /^(?:javascript|vbscript):/i.test(raw)) continue;
      urls.push(raw);
    }
    return urls;
  };
  const buildAssetVarMap = () => {
    const varToUrl = new Map();
    const urlToVar = new Map();
    const resolveCssUrl = (raw) => {
      if (raw.startsWith("data:") || raw.startsWith("blob:")) return raw;
      try { return new URL(raw, location.href).href; } catch { return raw; }
    };
    for (const sheet of document.styleSheets) {
      let rules;
      try { rules = sheet.cssRules; } catch { continue; }
      for (const rule of rules) {
        const style = rule.style;
        if (!style) continue;
        for (let i = 0; i < style.length; i++) {
          const prop = style[i];
          if (!prop.startsWith("--image-")) continue;
          const urls = extractCssUrls(style.getPropertyValue(prop));
          if (urls.length) {
            const resolved = resolveCssUrl(urls[0]);
            varToUrl.set(prop, resolved);
            urlToVar.set(resolved, prop);
          }
        }
      }
    }
    return { varToUrl, urlToVar, resolveCssUrl };
  };
  const collectImages = (container) => {
    const items = [];
    const { urlToVar, resolveCssUrl } = buildAssetVarMap();
    const seen = new Set();
    const push = (entry) => {
      const key = `${entry.elementUuid || ""}|${entry.sourceKind}|${entry.src}`;
      if (seen.has(key)) return;
      seen.add(key);
      items.push(entry);
    };
    for (const el of container.querySelectorAll("img")) {
      if (!isVisible(el)) continue;
      const src = el.currentSrc || el.src;
      const cssVar = urlToVar.get(resolveCssUrl(src));
      const elementUuid = el.getAttribute("data-plasmic-valkey")?.split(".").at(-1) || null;
      push({
        elementUuid,
        sourceKind: "img",
        src,
        alt: el.alt,
        loaded: el.complete && el.naturalWidth > 0,
        width: el.naturalWidth,
        height: el.naturalHeight,
        ...(cssVar ? { cssVar, assetUuid: cssVar.slice("--image-".length) } : {}),
      });
    }
    const candidates = container.querySelectorAll("*");
    for (const el of candidates) {
      if (el.tagName === "IMG" || !isContent(el) || !isVisible(el)) continue;
      const computed = getComputedStyle(el);
      const elementUuid = el.getAttribute("data-plasmic-valkey")?.split(".").at(-1) || null;
      const inlineBg = el.style?.backgroundImage || "";
      const inlineMask = el.style?.webkitMaskImage || el.style?.maskImage || "";
      for (const [sourceKind, value, inlineValue] of [
        ["background", computed.backgroundImage, inlineBg],
        ["mask", computed.webkitMaskImage || computed.maskImage, inlineMask],
      ]) {
        const urls = extractCssUrls(value);
        if (!urls.length) continue;
        const inlineVarMatch = inlineValue.match(/var\((--image-[A-Za-z0-9_-]+)\)/);
        for (const rawUrl of urls) {
          const src = resolveCssUrl(rawUrl);
          const cssVar = urlToVar.get(src) || (inlineVarMatch ? inlineVarMatch[1] : undefined);
          push({
            elementUuid,
            sourceKind,
            src,
            alt: "",
            loaded: src.startsWith("data:") ? true : null,
            width: null,
            height: null,
            ...(cssVar ? { cssVar, assetUuid: cssVar.slice("--image-".length) } : {}),
          });
        }
      }
    }
    return items;
  };
  const frameInfo = {
    frameUuid: document.documentElement.getAttribute("data-plasmic-frame-uuid"),
    width: innerWidth,
    height: innerHeight,
    contentHeight: document.documentElement.scrollHeight,
    truncated: false,
  };
  const isReady = (hasVisibleContent) =>
    document.documentElement.hasAttribute("data-plasmic-render-ready") ||
    (new URLSearchParams(location.hash.slice(1)).get("live") === "true" && hasVisibleContent());
  if (summaryOnly || imagesOnly) {
    const ready = isReady(() => [...root.querySelectorAll("*")].some(el => isContent(el) && isVisible(el)));
    const images = imagesOnly ? collectImages(root) : [];
    return { ...frameInfo, ready, elements: [], images };
  }
  const elements = [...root.querySelectorAll("*")].filter(isContent);
  const visible = elements.filter(isVisible);
  const visibleIndexes = new Map(visible.map((el, index) => [el, index]));
  const tableCells = new Map();
  for (const table of elements.filter((el) => el.tagName === "TABLE")) {
    const groups = new Map();
    for (const row of table.rows) {
      if (!groups.has(row.parentElement)) groups.set(row.parentElement, []);
      groups.get(row.parentElement).push(row);
    }
    const positions = new Map();
    let valid = true;
    for (const rows of groups.values()) {
      const occupiedUntil = [];
      rows.forEach((row, rowIndex) => {
        let column = 0;
        for (const cell of row.cells) {
          while (occupiedUntil[column] > rowIndex) column++;
          const span = cell.colSpan;
          const rowSpan = cell.rowSpan === 0 ? rows.length - rowIndex : cell.rowSpan;
          for (let offset = 0; offset < span; offset++) {
            if (occupiedUntil[column + offset] > rowIndex) valid = false;
            occupiedUntil[column + offset] = rowIndex + rowSpan;
          }
          positions.set(cell, { columnIndex: column, columnSpan: span });
          column += span;
        }
      });
    }
    // Malformed overlapping cells do not establish a logical column. The gate
    // reports the missing ownership instead of guessing from screen positions.
    if (valid) for (const [cell, position] of positions) tableCells.set(cell, position);
  }
  // Clone only for semantic text extraction; retain the live DOM for geometry.
  const textRoot = root.cloneNode(true);
  const textElements = [...textRoot.querySelectorAll("*")];
  const texts = new Map(elements.map((el) => [el, ""]));
  const sourceElements = [...root.querySelectorAll("*")];
  sourceElements.forEach((el, index) => {
    const style = getComputedStyle(el);
    if (
      ["SCRIPT", "STYLE", "LINK", "TEMPLATE"].includes(el.tagName) ||
      el.hidden ||
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.opacity === "0" ||
      el.hasAttribute("data-plasmic-editor-only")
    ) {
      textElements[index].remove();
    }
  });
  sourceElements.forEach((el, index) => {
    if (texts.has(el))
      texts.set(
        el,
        textRoot.contains(textElements[index])
          ? (textElements[index].textContent || "").trim().slice(0, 120)
          : "",
      );
  });
  return {
    ...frameInfo,
    ready: isReady(() => visible.length > 0),
    elements: visible.map((el, index) => {
      const rect = el.getBoundingClientRect();
      const valKey = el.getAttribute("data-plasmic-valkey");
      let cellContent;
      if (el.tagName === "TD" && getComputedStyle(el).position === "sticky") {
        const controls = [...el.querySelectorAll('a,button,input,select,[role="button"],[role="link"]')]
          .filter((control) => control.closest("td,th") === el && isVisible(control));
        if (controls.length) {
          const style = getComputedStyle(el);
          const paddingLeft = parseFloat(style.paddingLeft) || 0;
          const paddingRight = parseFloat(style.paddingRight) || 0;
          const borderLeft = parseFloat(style.borderLeftWidth) || 0;
          const borderRight = parseFloat(style.borderRightWidth) || 0;
          const bounds = controls.map((control) => control.getBoundingClientRect());
          const controlsLeft = Math.min(...bounds.map((bound) => bound.left));
          const controlsRight = Math.max(...bounds.map((bound) => bound.right));
          const contentLeft = rect.left + paddingLeft + borderLeft;
          const contentRight = rect.right - paddingRight - borderRight;
          cellContent = { tableIndex: visibleIndexes.get(el.closest("table")), ...tableCells.get(el),
            left: contentLeft, right: contentRight, controlsLeft, controlsRight, paddingLeft, paddingRight,
            requiredWidth: Math.ceil(controlsRight - controlsLeft + paddingLeft + paddingRight + borderLeft + borderRight),
            overflow: controlsLeft < contentLeft - 1 || controlsRight > contentRight + 1 };
        }
      }
      let left = rect.left;
      let right = rect.right;
      for (
        let parent = el.parentElement;
        parent;
        parent = parent.parentElement
      ) {
        if (parent === document.scrollingElement) continue;
        if (
          ["auto", "scroll", "hidden", "clip"].includes(
            getComputedStyle(parent).overflowX,
          )
        ) {
          const bounds = parent.getBoundingClientRect();
          left = Math.max(left, bounds.left + parent.clientLeft);
          right = Math.min(
            right,
            bounds.left + parent.clientLeft + parent.clientWidth,
          );
        }
      }
      return {
        index,
        elementUuid: valKey?.split(".").at(-1) || null,
        tag: el.tagName.toLowerCase(),
        text: texts.get(el),
        classes: el.className?.baseVal ?? el.className,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        horizontalOverflow:
          right > left && (left < -1 || right > innerWidth + 1),
        ...(cellContent ? { cellContent } : {}),
      };
    }),
    images: collectImages(root),
  };
}
function snapshotDocument(input) {
  const clone = document.documentElement.cloneNode(true);
  clone.removeAttribute("data-plasmic-canvas-inspection");
  clone.removeAttribute("data-plasmic-frame-uuid");
  clone.removeAttribute("data-plasmic-component-uuid");
  clone.removeAttribute("data-plasmic-render-ready");
  const originals = document.documentElement.querySelectorAll("*");
  const copies = clone.querySelectorAll("*");
  // Preserve inherited typography when canvas reset CSS is reloaded for export.
  originals.forEach((el, index) => {
    const copy = copies[index];
    if (input?.fullContent && el.tagName === "IMG") copy.setAttribute("loading", "eager");
    if (el instanceof HTMLInputElement) {
      // File values cannot be assigned; no selected file is included in an export.
      if (el.type !== "file") copy.setAttribute("value", el.value);
      copy.toggleAttribute("checked", el.checked);
    } else if (el instanceof HTMLTextAreaElement) {
      copy.textContent = el.value;
    } else if (el instanceof HTMLOptionElement) {
      copy.toggleAttribute("selected", el.selected);
    } else if (el instanceof HTMLCanvasElement && el.width && el.height) {
      const image = document.createElement("img");
      for (const attr of copy.attributes) image.setAttribute(attr.name, attr.value);
      image.src = (input?.reuseCanvasPixels && globalThis.__plasmicIslandVisualState?.canvasPixels.get(el)) || el.toDataURL();
      copy.replaceWith(image);
      copies[index] = image;
    }
    if (el.scrollLeft || el.scrollTop) {
      copy.setAttribute(
        "data-plasmic-export-scroll-left",
        String(el.scrollLeft),
      );
      copy.setAttribute("data-plasmic-export-scroll-top", String(el.scrollTop));
    }
    const computed = getComputedStyle(el);
    for (const property of [
      "font-family",
      "font-size",
      "font-weight",
      "font-style",
      "line-height",
      "letter-spacing",
      "color",
      "text-align",
      "text-transform",
      "white-space",
    ])
      copies[index].style.setProperty(
        property,
        computed.getPropertyValue(property),
      );
  });
  clone
    .querySelectorAll(
      "script, iframe, object, embed, base, [data-plasmic-slot-placeholder], [data-plasmic-editor-only]",
    )
    .forEach((el) => el.remove());
  clone.querySelectorAll("*").forEach((el) => {
    el.removeAttribute("data-plasmic-table-column-selected");
    [...el.attributes].forEach((attr) => {
      if (
        /^on/i.test(attr.name) ||
        /^(javascript|vbscript):/i.test(attr.value.trim())
      )
        el.removeAttribute(attr.name);
    });
  });
  // Canvas CSS can be inserted via CSSOM without text nodes.
  const css = [...document.styleSheets]
    .map((sheet) => {
      try {
        if (sheet.ownerNode?.hasAttribute("data-plasmic-editor-style") &&
          !(input?.preserveContentEditor &&
            document.documentElement.hasAttribute("data-plasmic-content-editor") &&
            sheet.ownerNode.hasAttribute("data-plasmic-content-editor-style")))
          return "";
        return [...sheet.cssRules].map((rule) => rule.cssText).join("\n");
      } catch {
        return "";
      }
    })
    .join("\n");
  clone.querySelectorAll("style").forEach((el) => el.remove());
  const head = clone.querySelector("head");
  clone
    .querySelectorAll('link[rel="stylesheet"]')
    .forEach((el) => head.append(el));
  const base = document.createElement("base");
  base.href = location.href;
  head.prepend(base);
  const policy = document.createElement("meta");
  const nonce = crypto.randomUUID();
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = `script-src 'nonce-${nonce}'; object-src 'none'; frame-src 'none'; form-action 'none'`;
  head.prepend(policy);
  clone
    .querySelectorAll('meta[charset], meta[http-equiv="Content-Type" i]')
    .forEach((el) => el.remove());
  const encoding = document.createElement("meta");
  encoding.setAttribute("charset", "utf-8");
  head.prepend(encoding);
  const style = document.createElement("style");
  style.textContent =
    css +
    "\nhtml,body{margin:0!important} [data-plasmic-slot-placeholder]{display:none!important}";
  head.append(style);
  // Only this generated state restorer may run; authored scripts remain removed.
  const restore = document.createElement("script");
  restore.setAttribute("nonce", nonce);
  restore.textContent = `window.addEventListener("load", () => {
    const restore = () => document.querySelectorAll("[data-plasmic-export-scroll-left]").forEach(el => {
      el.scrollLeft = Number(el.getAttribute("data-plasmic-export-scroll-left"));
      el.scrollTop = Number(el.getAttribute("data-plasmic-export-scroll-top"));
    });
    restore();
    document.fonts?.ready.then(restore);
  });`;
  head.append(restore);
  return "<!doctype html>\n" + clone.outerHTML;
}
async function readyDocument() {
  await Promise.race([
    document.fonts.ready,
    new Promise((resolve) => setTimeout(resolve, 5000)),
  ]);
  const root = document.querySelector(".__wab_val_root") || document.body;
  const images = [...root.querySelectorAll("img")].filter((img) => {
    if (img.closest('[hidden],[data-plasmic-editor-only]')) return false;
    for (let node = img; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || style.opacity === "0") return false;
    }
    const rect = img.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });
  await Promise.all(
    images.map((img) =>
      img.complete
        ? Promise.resolve()
        : new Promise((resolve) => {
            img.addEventListener("load", resolve, { once: true });
            img.addEventListener("error", resolve, { once: true });
            setTimeout(resolve, 10000);
          }),
    ),
  );
  const cssImageUrls = new Set();
  const cssUrlRe = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)/gi;
  for (const el of root.querySelectorAll("*")) {
    const computed = getComputedStyle(el);
    for (const value of [computed.backgroundImage, computed.webkitMaskImage, computed.maskImage]) {
      if (!value || value === "none") continue;
      let match;
      cssUrlRe.lastIndex = 0;
      while ((match = cssUrlRe.exec(value)) !== null) {
        const raw = (match[1] ?? match[2] ?? match[3] ?? "").trim();
        if (raw && !raw.startsWith("data:") && !/^(?:javascript|vbscript):/i.test(raw)) {
          cssImageUrls.add(raw);
        }
      }
    }
  }
  if (cssImageUrls.size) {
    await Promise.all(
      [...cssImageUrls].map(
        (url) =>
          new Promise((resolve) => {
            const loader = new Image();
            const done = () => resolve();
            loader.addEventListener("load", done, { once: true });
            loader.addEventListener("error", done, { once: true });
            loader.src = url;
            setTimeout(done, 10000);
          }),
      ),
    );
  }
  await Promise.race([
    new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    ),
    new Promise((resolve) => setTimeout(resolve, 100)),
  ]);
  document
    .querySelectorAll("[data-plasmic-export-scroll-left]")
    .forEach((el) => {
      el.scrollLeft = Number(
        el.getAttribute("data-plasmic-export-scroll-left"),
      );
      el.scrollTop = Number(el.getAttribute("data-plasmic-export-scroll-top"));
    });
  return Math.max(
    document.documentElement.scrollHeight,
    document.body.scrollHeight,
  );
}
const js = (fn, input) => `(${fn.toString()})(${JSON.stringify(input)})`;
async function canvasFrames(win, inspectionId, inspect = inspectCanvas, input, signal, frameUuid) {
  const previewMode = /^(?:\/projects\/[^/]+\/preview\/?|\/d\/[\w-]{10})$/.test(new URL(win.webContents.getURL()).pathname);
  const end = Date.now() + 20000;
  if (frameUuid) {
    const deadline = AbortSignal.timeout(20000);
    signal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    input = { ...input, frameUuid };
  }
  while (Date.now() < end) {
    signal?.throwIfAborted();
    const frames = win.webContents.mainFrame.framesInSubtree.filter((frame) => {
      if (inspectionId) return true;
      try {
        const url = new URL(frame.url);
        const flags = new URLSearchParams(url.hash.slice(1));
        return (
          ["http:", "https:"].includes(url.protocol) &&
          flags.get(previewMode ? "live" : "canvas") === "true"
        );
      } catch {
        return false;
      }
    });
    const results = [];
    const scanFrame = async (frame) => {
      if (frame.isDestroyed?.()) return;
      try {
        if (inspectionId) {
          const marker = await abortable(signal, () => frame.executeJavaScript(
            'document.documentElement.getAttribute("data-plasmic-canvas-inspection")',
          ));
          if (marker !== inspectionId) return;
        }
        const layout = await abortable(signal, () => frame.executeJavaScript(js(inspect, input)));
        if (layout.ready && (!frameUuid || layout.frameUuid === frameUuid)) {
          return { frame, layout };
        }
      } catch (error) {
        signal?.throwIfAborted();
        if (!frame.isDestroyed?.()) throw error;
      }
    };
    // Bound simultaneous DOM serialization and preserve authored frame order.
    for (let offset = 0; offset < frames.length; offset += 4) {
      const batch = await Promise.all(frames.slice(offset, offset + 4).map(scanFrame));
      results.push(...batch.filter(Boolean));
    }
    if (results.length) return results;
    await abortable(signal, () => new Promise((resolve) => setTimeout(resolve, 150)));
  }
  throw new Error(
    frameUuid
      ? `Artboard ${frameUuid} did not report render-ready within 20s`
      : "No rendered canvas available: no artboard reported render-ready within 20s. Pass componentUuid or frameUuid to render a background artboard, or retry after the canvas finishes loading",
  );
}
async function renderCanvas(win, input = {}, signal) {
  const available = await canvasFrames(
    win, input.inspectionId, undefined, { summaryOnly: !input.artboardElementUuid },
    signal, input.liveCanvas ? input.frameUuid : undefined,
  );
  const matchingFrames = input.frameUuid
    ? available.filter(({ layout }) => layout.frameUuid === input.frameUuid)
    : available;
  const frames = input.artboardElementUuid
    ? matchingFrames.filter(({ layout }) =>
        layout.elements.some(
          (el) => el.elementUuid === input.artboardElementUuid,
        ),
      )
    : matchingFrames;
  if (!frames.length)
    throw new Error(
      "Artboard containing the requested element is not rendered",
    );
  let selected;
  if (input.frameUuid || input.artboardElementUuid || frames.length === 1) {
    if (frames.length !== 1)
      throw new Error("Multiple artboards match; specify frameUuid");
    selected = frames[0];
  } else {
    const context = await win.webContents.executeJavaScript(`(async () => {
      const result = await window.PLASMIC_AI_TOOLS.getEditorContext({});
      if (!result.success) throw new Error(result.error.message);
      return JSON.parse(result.output);
    })()`);
    selected = frames.find(
      ({ layout }) => layout.frameUuid === context.frameUuid,
    );
    if (!selected)
      throw new Error(
        "Multiple artboards available; select an artboard or specify frameUuid",
      );
  }
  const html = await selected.frame.executeJavaScript(js(snapshotDocument, { fullContent: input.fullContent }));
  const width = input.width || selected.layout.width;
  const height = input.height || selected.layout.height;
  if (height > 16384)
    throw new Error("Canvas height exceeds 16384 pixels; specify a cropped height");
  const sourceViewport = { width: selected.layout.width, height: selected.layout.height };
  const resized = width !== sourceViewport.width || height !== sourceViewport.height;
  const raster = input.format !== "html" && input.format !== "pdf";
  if (input.format === "html" && !input.elementUuid && !input.fullContent) {
    return { html, width, height, frameUuid: selected.layout.frameUuid, sourceViewport, resized };
  }
  const scale = input.scale ?? 1;
  const scales = Array.isArray(input.scales) && input.scales.length ? input.scales : [scale];
  const transparent = Boolean(input.transparent && (input.format === "png" || input.format === "webp"));
  const preview = new BrowserWindow({
    show: false,
    width,
    height,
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
        origin = new URL(selected.frame.url).origin;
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
    const fullContent = input.fullContent
      ? await preview.webContents.executeJavaScript(js(expandFullContent))
      : undefined;
    const captureWidth = fullContent?.width ?? width;
    const captureHeight = fullContent?.height ?? height;
    let rect;
    if (input.elementUuid) {
      rect = await preview.webContents.executeJavaScript(`(() => {
        const matches = [...document.querySelectorAll("[data-plasmic-valkey]")].filter(el => el.getAttribute("data-plasmic-valkey").split(".").at(-1) === ${JSON.stringify(input.elementUuid)}).map(el => el.getBoundingClientRect()).filter(r => r.width > 0 && r.height > 0);
        if (!matches.length) throw new Error("Element is not visible in this artboard");
        const x = Math.floor(Math.min(...matches.map(r => r.x)));
        const y = Math.floor(Math.min(...matches.map(r => r.y)));
        return {x, y, width: Math.ceil(Math.max(...matches.map(r => r.right))) - x, height: Math.ceil(Math.max(...matches.map(r => r.bottom))) - y};
      })()`);
      if (
        rect.x < 0 ||
        rect.y < 0 ||
        rect.x + rect.width > captureWidth ||
        rect.y + rect.height > captureHeight
      )
        throw new Error(
          "Element extends beyond the captured artboard; increase width/height",
        );
    }
    const clip = rect ?? { x: 0, y: 0, width: captureWidth, height: captureHeight };
    const maxPixels = fullContent ? 20_000_000 : 40_000_000;
    const captures = [];
    let image;
    let webp;
    if (raster) {
      for (const s of scales) {
        const outW = Math.ceil(clip.width * s);
        const outH = Math.ceil(clip.height * s);
        if (outW > 16383 || outH > 16383 || outW * outH > maxPixels) {
          throw new Error(
            `Capture at ${s}x (${outW}×${outH}) exceeds 16383 pixels per side or ${maxPixels / 1_000_000} megapixels; use a lower scale or smaller elementUuid region`,
          );
        }
      }
      if (preview.webContents.debugger) {
        const debuggerClient = preview.webContents.debugger;
        debuggerClient.attach("1.3");
        try {
          if (transparent) {
            await debuggerClient.sendCommand("Emulation.setDefaultBackgroundColorOverride", {
              color: { r: 0, g: 0, b: 0, a: 0 },
            });
          }
          for (const s of scales) {
            const captured = await debuggerClient.sendCommand("Page.captureScreenshot", {
              format: "png",
              captureBeyondViewport: true,
              fromSurface: true,
              clip: { ...clip, scale: s },
            });
            const pngBuffer = Buffer.from(captured.data, "base64");
            const outW = Math.round(clip.width * s);
            const outH = Math.round(clip.height * s);
            captures.push({ scale: s, pngBuffer, width: outW, height: outH });
          }
        } finally {
          if (transparent) {
            await debuggerClient.sendCommand("Emulation.setDefaultBackgroundColorOverride", {}).catch(() => {});
          }
          debuggerClient.detach();
        }
        image = nativeImage.createFromBuffer(captures[0].pngBuffer);
      } else if (fullContent) {
        throw new Error("CDP screenshot API is unavailable for full-content capture");
      } else {
        // Fallback for mock/legacy BrowserWindow instances without debugger.
        const bitmap = await paintWindow(preview, width, height);
        image = rect ? bitmap.crop(rect) : bitmap;
        const pngBuffer = image.toPNG();
        captures.push({ scale: 1, pngBuffer, width: clip.width, height: clip.height });
      }
    }
    if (input.format === "webp" && captures.length) {
      const sharp = require("sharp");
      webp = await sharp(captures[0].pngBuffer)
        .webp({ quality: input.quality || 90, alphaQuality: 100 })
        .toBuffer();
    }
    if (input.format === "pdf") {
      // Print one bounded artboard, including when authored content is taller.
      // CSS page dimensions avoid rounding mismatches at the pagination edge.
      await preview.webContents.executeJavaScript(`(() => {
        const style = document.createElement("style");
        style.textContent = ${JSON.stringify(`@media print {
          @page { size: ${width}px ${height}px; margin: 0; }
          html, body { width: ${width}px !important; height: ${height}px !important;
            min-height: 0 !important; max-height: ${height}px !important;
            margin: 0 !important; padding: 0 !important; overflow: hidden !important;
            box-sizing: border-box !important; }
        }`)};
        document.head.append(style);
      })()`);
    }
    return {
      image,
      captures,
      html,
      webp,
      width: clip.width,
      height: clip.height,
      transparent,
      ...(fullContent ? { fullContent } : {}),
      frameUuid: selected.layout.frameUuid,
      sourceViewport,
      resized,
      pdf:
        input.format === "pdf"
          ? await preview.webContents.printToPDF({
              printBackground: true,
              preferCSSPageSize: true,
              pageSize: { width: width / 96, height: height / 96 },
              margins: { top: 0, bottom: 0, left: 0, right: 0 },
            })
          : undefined,
    };
  } finally {
    if (exportToken) deleteExportHtml(exportToken);
    preview.destroy();
  }
}
function scaleOutputPath(outputPath, scale, multiScale) {
  if (!multiScale || scale === 1) return outputPath;
  const parsed = path.parse(outputPath);
  const label = Number.isInteger(scale) ? String(scale) : String(scale).replace(/\.?0+$/, "");
  return path.join(parsed.dir, `${parsed.name}@${label}x${parsed.ext}`);
}
async function encodeExportBuffer(pngBuffer, format, quality = 90, transparent = false) {
  if (format === "png") {
    try {
      const sharp = require("sharp");
      return await sharp(pngBuffer).png().toBuffer();
    } catch {
      return pngBuffer;
    }
  }
  const sharp = require("sharp");
  let pipeline = sharp(pngBuffer);
  if (format === "jpeg") {
    pipeline = pipeline.flatten({ background: { r: 255, g: 255, b: 255 } }).jpeg({ quality });
  } else if (format === "webp") {
    pipeline = pipeline.webp({ quality, alphaQuality: transparent ? 100 : 90 });
  }
  return pipeline.toBuffer();
}
async function exportCanvas(win, input, signal) {
  if (!path.isAbsolute(input.outputPath))
    throw new Error("outputPath must be absolute");
  if (path.extname(input.outputPath).toLowerCase() !== "." + input.format)
    throw new Error("File extension must match export format");
  if (input.scale !== undefined && input.scales !== undefined)
    throw new Error("Specify either scale or scales, not both");
  const isMultiScale = Array.isArray(input.scales) && input.scales.length > 0;
  if (isMultiScale && ["html", "pdf"].includes(input.format))
    throw new Error("scales is only supported for raster formats (png, jpeg, webp)");
  if (input.transparent && !["png", "webp"].includes(input.format))
    throw new Error("transparent is only supported for png and webp formats");
  const result = await renderCanvas(win, input, signal);
  if (isMultiScale || (result.captures?.length && ["png", "jpeg", "webp"].includes(input.format))) {
    const exports = [];
    for (const capture of result.captures) {
      const targetPath = scaleOutputPath(input.outputPath, capture.scale, isMultiScale);
      const data =
        input.format === "png" && !input.transparent && capture.pngBuffer
          ? capture.pngBuffer
          : await encodeExportBuffer(
              capture.pngBuffer,
              input.format,
              input.quality || 90,
              result.transparent,
            );
      const writeFlag = input.overwrite ? "w" : "wx";
      signal?.throwIfAborted();
      await fs.writeFile(targetPath, data, { flag: writeFlag });
      exports.push({
        path: targetPath,
        format: input.format,
        scale: capture.scale,
        width: capture.width,
        height: capture.height,
        bytes: Buffer.byteLength(data),
        transparent: result.transparent,
      });
    }
    if (isMultiScale) {
      return {
        exports,
        format: input.format,
        interactive: false,
        rendering: "static",
        sourceViewport: result.sourceViewport,
        resized: result.resized,
      };
    }
    const single = exports[0];
    return {
      ...single,
      interactive: false,
      rendering: "static",
      sourceViewport: result.sourceViewport,
      resized: result.resized,
    };
  }
  const data =
    input.format === "html"
      ? result.html
      : input.format === "pdf"
        ? result.pdf
        : input.format === "jpeg"
          ? result.image.toJPEG(input.quality || 90)
          : input.format === "webp"
            ? result.webp
            : result.image.toPNG();
  signal?.throwIfAborted();
  await fs.writeFile(input.outputPath, data, { flag: input.overwrite ? "w" : "wx" });
  return {
    path: input.outputPath,
    format: input.format,
    scale: 1,
    width: result.width,
    height: result.height,
    bytes: Buffer.byteLength(data),
    transparent: false,
    interactive: false,
    rendering: "static",
    sourceViewport: result.sourceViewport,
    resized: result.resized,
  };
}
function paintWindow(window, width, height) {
  return new Promise((resolve, reject) => {
    const contents = window.webContents;
    const cleanup = () => {
      clearTimeout(timer);
      contents.removeListener("paint", painted);
      contents.removeListener("destroyed", destroyed);
    };
    const painted = (_event, _dirty, image) => {
      const size = image.getSize();
      if (size.width !== width || size.height !== height) return;
      cleanup(); resolve(image);
    };
    const destroyed = () => { cleanup(); reject(new Error("Canvas renderer was closed")); };
    const timer = setTimeout(() => { cleanup(); reject(new Error("Offscreen canvas did not finish painting")); }, 10000);
    contents.on("paint", painted);
    contents.once("destroyed", destroyed);
    contents.invalidate();
  });
}
module.exports = { canvasFrames, renderCanvas, exportCanvas, snapshotDocument, readyDocument, paintWindow };
