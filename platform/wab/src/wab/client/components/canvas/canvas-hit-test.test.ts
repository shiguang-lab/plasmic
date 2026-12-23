import {
  SvgAlphaMask,
  SvgAlphaMaskEntry,
  clearSvgAlphaMaskCacheForTests,
  computeHitRadiusCssPx,
  computeImageHitPoint,
  getOrLoadSvgAlphaMask,
  hitTestAlphaMask,
  isSvgImageSrc,
  isTransparentColor,
  pickCanvasTargetFromStack,
} from "@/wab/client/components/canvas/canvas-hit-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function makeMask(
  width: number,
  height: number,
  isOpaque: (x: number, y: number) => boolean,
): SvgAlphaMask {
  const alpha = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      alpha[y * width + x] = isOpaque(x, y) ? 255 : 0;
    }
  }
  return { width, height, alpha };
}

function setRect(
  elt: Element,
  rect: { left: number; top: number; width: number; height: number },
) {
  Object.defineProperty(elt, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      ...rect,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => rect,
    }),
  });
}

describe("canvas-hit-test", () => {
  const realGetComputedStyle = window.getComputedStyle.bind(window);

  beforeEach(() => {
    // JSDOM does not implement computed pseudo-element styles; return empty content unless overridden.
    vi.spyOn(window, "getComputedStyle").mockImplementation((elt, pseudo) => {
      if (pseudo) {
        return { content: "none" } as CSSStyleDeclaration;
      }
      return realGetComputedStyle(elt);
    });
  });

  afterEach(() => {
    clearSvgAlphaMaskCacheForTests();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("detects transparent CSS colors accurately", () => {
    expect(isTransparentColor("")).toBe(true);
    expect(isTransparentColor("transparent")).toBe(true);
    expect(isTransparentColor("rgba(0, 0, 0, 0)")).toBe(true);
    expect(isTransparentColor("rgba(15, 23, 42, 0.0)")).toBe(true);
    expect(isTransparentColor("rgb(0 0 0 / 0)")).toBe(true);
    expect(isTransparentColor("rgba(255, 255, 255, 0%)")).toBe(true);

    expect(isTransparentColor("#ffffff")).toBe(false);
    expect(isTransparentColor("rgb(255, 255, 255)")).toBe(false);
    expect(isTransparentColor("rgba(0, 0, 0, 0.45)")).toBe(false);
    expect(isTransparentColor("rgb(0 0 0 / 10%)")).toBe(false);
  });

  it("identifies SVG image URLs", () => {
    expect(isSvgImageSrc("https://cdn.example.com/a.svg")).toBe(true);
    expect(isSvgImageSrc("https://cdn.example.com/a.SVG?v=2")).toBe(true);
    expect(isSvgImageSrc("data:image/svg+xml;utf8,<svg/>")).toBe(true);
    expect(isSvgImageSrc("https://cdn.example.com/a.png")).toBe(false);
    expect(isSvgImageSrc("")).toBe(false);
  });

  it("maps client points through object-fit modes", () => {
    const rect = { left: 0, top: 0, width: 200, height: 100 };

    // contain: 100x100 natural inside 200x100 box => drawn at x:[50..150], y:[0..100]
    expect(
      computeImageHitPoint(20, 50, rect, 100, 100, "contain", "50% 50%"),
    ).toBeUndefined();
    const contained = computeImageHitPoint(
      100,
      50,
      rect,
      100,
      100,
      "contain",
      "50% 50%",
    );
    expect(contained).toEqual({
      u: 0.5,
      v: 0.5,
      contentWidth: 100,
      contentHeight: 100,
    });

    // cover: 100x100 natural inside 200x100 box => drawn at 200x200 offset y:-50
    const covered = computeImageHitPoint(
      100,
      50,
      rect,
      100,
      100,
      "cover",
      "50% 50%",
    );
    expect(covered).toEqual({
      u: 0.5,
      v: 0.5,
      contentWidth: 200,
      contentHeight: 200,
    });

    // fill stretches directly across rect
    expect(
      computeImageHitPoint(50, 25, rect, 100, 100, "fill", "50% 50%"),
    ).toEqual({
      u: 0.25,
      v: 0.25,
      contentWidth: 200,
      contentHeight: 100,
    });
  });

  it("hits SVG strokes within tolerance and misses empty transparent pixels", () => {
    const mask = makeMask(200, 200, (x) => x === 100 || x === 101);
    const onLine = { u: 100 / 200, v: 0.5, contentWidth: 200, contentHeight: 200 };
    const nearLine = { u: 103 / 200, v: 0.5, contentWidth: 200, contentHeight: 200 };
    const away = { u: 40 / 200, v: 0.5, contentWidth: 200, contentHeight: 200 };

    expect(hitTestAlphaMask(mask, onLine, 4)).toBe(true);
    expect(hitTestAlphaMask(mask, nearLine, 4)).toBe(true);
    expect(hitTestAlphaMask(mask, away, 4)).toBe(false);
    expect(hitTestAlphaMask(mask, undefined, 4)).toBe(false);
  });

  it("selects individual crossing connector SVGs and passes through transparent pixels and wrappers", () => {
    document.body.innerHTML = "";
    const root = document.createElement("div");
    root.className = "__wab_val_root";
    const section = document.createElement("section");
    const button = document.createElement("button");
    button.textContent = "Pedir ahora";
    section.appendChild(button);

    const overlay = document.createElement("div");
    overlay.style.position = "absolute";
    overlay.style.left = "0px";
    overlay.style.top = "0px";
    overlay.style.width = "1000px";
    overlay.style.height = "1000px";
    overlay.style.zIndex = "20";

    // Narrow tall per-connector SVG (69x600px) — vertical line at x = 50 (relative to its own rect left: 430)
    const verticalLine = document.createElement("img");
    verticalLine.setAttribute("src", "https://cdn.example.com/vertical.svg");
    verticalLine.style.position = "absolute";
    setRect(verticalLine, { left: 430, top: 100, width: 69, height: 600 });
    Object.defineProperty(verticalLine, "naturalWidth", { value: 69 });
    Object.defineProperty(verticalLine, "naturalHeight", { value: 600 });

    // Wide crossing connector SVG (800x400px) — horizontal line at y = 200 (relative to its own rect top: 200)
    const horizontalLine = document.createElement("img");
    horizontalLine.setAttribute("src", "https://cdn.example.com/horizontal.svg");
    horizontalLine.style.position = "absolute";
    setRect(horizontalLine, { left: 100, top: 200, width: 800, height: 400 });
    Object.defineProperty(horizontalLine, "naturalWidth", { value: 800 });
    Object.defineProperty(horizontalLine, "naturalHeight", { value: 400 });

    const labelWrapper = document.createElement("div");
    labelWrapper.style.position = "absolute";
    labelWrapper.style.width = "200px";
    labelWrapper.style.height = "30px";
    const pill = document.createElement("span");
    pill.style.backgroundColor = "rgb(255, 241, 240)";
    pill.style.border = "1px solid rgb(220, 74, 56)";
    pill.textContent = "点击警示公告";
    labelWrapper.appendChild(pill);

    overlay.appendChild(verticalLine);
    overlay.appendChild(horizontalLine);
    overlay.appendChild(labelWrapper);
    root.appendChild(section);
    root.appendChild(overlay);
    document.body.appendChild(root);

    const canvasOverlay = document.createElement("div");
    canvasOverlay.className = "__wab_canvas_overlay";

    const masks: Record<string, SvgAlphaMask> = {
      "https://cdn.example.com/vertical.svg": makeMask(
        69,
        600,
        (x) => x >= 49 && x <= 51,
      ),
      "https://cdn.example.com/horizontal.svg": makeMask(
        800,
        400,
        (_x, y) => y >= 199 && y <= 201,
      ),
    };
    const options = {
      isCanvasOverlay: (elt: Element) => elt === canvasOverlay,
      getSvgAlphaMask: (src: string): SvgAlphaMaskEntry => ({
        status: "ready",
        mask: masks[src],
      }),
    };

    // Clicking empty space inside both SVGs passes through to the button underneath.
    expect(
      pickCanvasTargetFromStack(
        [canvasOverlay, horizontalLine, verticalLine, overlay, button, section, root],
        440,
        250,
        window,
        options,
      ),
    ).toBe(button);

    // Clicking directly on the narrow tall vertical SVG line selects verticalLine (passes through horizontalLine).
    expect(
      pickCanvasTargetFromStack(
        [canvasOverlay, horizontalLine, verticalLine, overlay, button, section, root],
        480,
        250,
        window,
        options,
      ),
    ).toBe(verticalLine);

    // Clicking on the crossing horizontal SVG line selects horizontalLine (top-most drawn stroke).
    expect(
      pickCanvasTargetFromStack(
        [canvasOverlay, horizontalLine, verticalLine, overlay, button, section, root],
        480,
        400,
        window,
        options,
      ),
    ).toBe(horizontalLine);

    // Clicking on the pill selects the pill directly.
    expect(
      pickCanvasTargetFromStack(
        [canvasOverlay, pill, labelWrapper, overlay, button, section, root],
        300,
        300,
        window,
        options,
      ),
    ).toBe(pill);

    // Clicking transparent wrapper margin beside the pill passes through.
    expect(
      pickCanvasTargetFromStack(
        [canvasOverlay, labelWrapper, overlay, button, section, root],
        210,
        300,
        window,
        options,
      ),
    ).toBe(button);
  });

  it("keeps small icons, thin dividers, normal-flow SVGs, leaf boxes, and loading masks selectable", () => {
    document.body.innerHTML = "";
    const parent = document.createElement("div");
    const smallIcon = document.createElement("img");
    smallIcon.setAttribute("src", "https://cdn.example.com/icon.svg");
    smallIcon.style.position = "absolute";
    setRect(smallIcon, { left: 0, top: 0, width: 32, height: 32 });

    const divider = document.createElement("img");
    divider.setAttribute("src", "https://cdn.example.com/divider.svg");
    divider.style.position = "absolute";
    setRect(divider, { left: 0, top: 0, width: 400, height: 2 });

    const inlineBanner = document.createElement("img");
    inlineBanner.setAttribute("src", "https://cdn.example.com/banner.svg");
    inlineBanner.style.position = "relative";
    setRect(inlineBanner, { left: 0, top: 0, width: 325, height: 130 });

    const leafSpacer = document.createElement("div");
    leafSpacer.style.position = "absolute";

    const opaqueOverlay = document.createElement("div");
    opaqueOverlay.style.position = "absolute";
    opaqueOverlay.style.backgroundColor = "rgba(0, 0, 0, 0.45)";
    opaqueOverlay.appendChild(document.createElement("div"));

    const emptyMask = makeMask(200, 200, () => false);
    const readyEmpty = () => ({ status: "ready" as const, mask: emptyMask });
    const opts = {
      isCanvasOverlay: () => false,
      getSvgAlphaMask: readyEmpty,
    };

    expect(
      pickCanvasTargetFromStack([smallIcon, parent], 10, 10, window, opts),
    ).toBe(smallIcon);
    expect(
      pickCanvasTargetFromStack([divider, parent], 10, 1, window, opts),
    ).toBe(divider);
    expect(
      pickCanvasTargetFromStack([inlineBanner, parent], 10, 10, window, opts),
    ).toBe(inlineBanner);
    expect(
      pickCanvasTargetFromStack([leafSpacer, parent], 10, 10, window, opts),
    ).toBe(leafSpacer);
    expect(
      pickCanvasTargetFromStack([opaqueOverlay, parent], 10, 10, window, opts),
    ).toBe(opaqueOverlay);

    // Short horizontal gutter connectors (>= 64x16) should pass through transparent pixels.
    const shortConnector = document.createElement("img");
    shortConnector.setAttribute("src", "https://cdn.example.com/arrow.svg");
    shortConnector.style.position = "absolute";
    setRect(shortConnector, { left: 0, top: 0, width: 88, height: 24 });
    expect(
      pickCanvasTargetFromStack([shortConnector, parent], 10, 4, window, opts),
    ).toBe(parent);

    // Loading mask fails open so element remains selectable until rasterized.
    const bigSvg = document.createElement("img");
    bigSvg.setAttribute("src", "https://cdn.example.com/big.svg");
    bigSvg.style.position = "absolute";
    setRect(bigSvg, { left: 0, top: 0, width: 500, height: 500 });
    expect(
      pickCanvasTargetFromStack([bigSvg, parent], 10, 10, window, {
        isCanvasOverlay: () => false,
        getSvgAlphaMask: () => ({ status: "loading" }),
      }),
    ).toBe(bigSvg);

    // SVG overlay with visible background or border remains selectable on its painted box.
    const borderedSvg = document.createElement("img");
    borderedSvg.setAttribute("src", "https://cdn.example.com/bordered.svg");
    borderedSvg.style.position = "absolute";
    borderedSvg.style.backgroundColor = "rgb(255, 255, 255)";
    setRect(borderedSvg, { left: 0, top: 0, width: 500, height: 500 });
    expect(
      pickCanvasTargetFromStack([borderedSvg, parent], 10, 10, window, opts),
    ).toBe(borderedSvg);

    // Static SVG inside a transparent absolute overlay still passes through transparent pixels.
    const transparentOverlay = document.createElement("div");
    transparentOverlay.style.position = "absolute";
    const staticOverlaySvg = document.createElement("img");
    staticOverlaySvg.setAttribute("src", "https://cdn.example.com/nested.svg");
    setRect(staticOverlaySvg, { left: 0, top: 0, width: 500, height: 500 });
    transparentOverlay.appendChild(staticOverlaySvg);
    expect(
      pickCanvasTargetFromStack(
        [staticOverlaySvg, transparentOverlay, parent],
        10,
        10,
        window,
        opts,
      ),
    ).toBe(parent);

    // Static SVG inside an opaque absolute card keeps its full bounding box selectable.
    const cardOverlay = document.createElement("div");
    cardOverlay.style.position = "absolute";
    cardOverlay.style.backgroundColor = "rgb(255, 255, 255)";
    const cardSvg = document.createElement("img");
    cardSvg.setAttribute("src", "https://cdn.example.com/card.svg");
    setRect(cardSvg, { left: 0, top: 0, width: 500, height: 500 });
    cardOverlay.appendChild(cardSvg);
    expect(
      pickCanvasTargetFromStack([cardSvg, cardOverlay, parent], 10, 10, window, opts),
    ).toBe(cardSvg);

    // Non-translate transform (e.g. rotate) fails open to avoid misaligned alpha hits.
    const rotatedSvg = document.createElement("img");
    rotatedSvg.setAttribute("src", "https://cdn.example.com/rotated.svg");
    rotatedSvg.style.position = "absolute";
    rotatedSvg.style.transform = "rotate(45deg)";
    setRect(rotatedSvg, { left: 0, top: 0, width: 500, height: 500 });
    expect(
      pickCanvasTargetFromStack([rotatedSvg, parent], 10, 10, window, opts),
    ).toBe(rotatedSvg);

    // Pure translate transform still passes through transparent pixels.
    const translatedSvg = document.createElement("img");
    translatedSvg.setAttribute("src", "https://cdn.example.com/translated.svg");
    translatedSvg.style.position = "absolute";
    translatedSvg.style.transform = "translate(10px, 20px)";
    setRect(translatedSvg, { left: 0, top: 0, width: 500, height: 500 });
    expect(
      pickCanvasTargetFromStack([translatedSvg, parent], 10, 10, window, opts),
    ).toBe(parent);

    // Container with webkitBackdropFilter stays selectable.
    const blurOverlay = document.createElement("div");
    blurOverlay.style.position = "absolute";
    blurOverlay.appendChild(document.createElement("div"));
    vi.mocked(window.getComputedStyle).mockImplementation((elt, pseudo) => {
      if (pseudo) {
        return { content: "none" } as CSSStyleDeclaration;
      }
      if (elt === blurOverlay) {
        return {
          ...realGetComputedStyle(elt),
          webkitBackdropFilter: "blur(8px)",
        } as CSSStyleDeclaration;
      }
      return realGetComputedStyle(elt);
    });
    expect(
      pickCanvasTargetFromStack([blurOverlay, parent], 10, 10, window, opts),
    ).toBe(blurOverlay);
  });

  it("handles padding, swapped object-position keywords, and zoom-aware hit radius", () => {
    // 200x100 with 20px horizontal and 10px vertical padding => content box 160x80 at (20, 10)
    expect(
      computeImageHitPoint(
        10,
        50,
        { left: 0, top: 0, width: 200, height: 100 },
        100,
        100,
        "fill",
        "50% 50%",
        { top: 10, right: 20, bottom: 10, left: 20 },
      ),
    ).toBeUndefined();
    expect(
      computeImageHitPoint(
        100,
        50,
        { left: 0, top: 0, width: 200, height: 100 },
        100,
        100,
        "fill",
        "50% 50%",
        { top: 10, right: 20, bottom: 10, left: 20 },
      ),
    ).toEqual({
      u: 0.5,
      v: 0.5,
      contentWidth: 160,
      contentHeight: 80,
    });

    // Swapped object-position: "top left" places contain image at top-left corner.
    expect(
      computeImageHitPoint(
        25,
        25,
        { left: 0, top: 0, width: 200, height: 100 },
        100,
        100,
        "contain",
        "top left",
      ),
    ).toEqual({
      u: 0.25,
      v: 0.25,
      contentWidth: 100,
      contentHeight: 100,
    });

    expect(computeHitRadiusCssPx(1)).toBe(4);
    expect(computeHitRadiusCssPx(2)).toBe(4);
    expect(computeHitRadiusCssPx(0.5)).toBe(8);
    expect(computeHitRadiusCssPx(0.25)).toBe(16);
    expect(computeHitRadiusCssPx(0.1)).toBe(24);
    expect(computeHitRadiusCssPx(0)).toBe(4);

    // At 0.25x zoom, a point 12 iframe px from the stroke still hits the connector.
    const parent = document.createElement("div");
    const line = document.createElement("img");
    line.setAttribute("src", "https://cdn.example.com/zoom.svg");
    line.style.position = "absolute";
    setRect(line, { left: 0, top: 0, width: 400, height: 400 });
    Object.defineProperty(line, "naturalWidth", { value: 400 });
    Object.defineProperty(line, "naturalHeight", { value: 400 });
    const mask = makeMask(400, 400, (x) => x === 200);
    const baseOpts = {
      isCanvasOverlay: () => false,
      getSvgAlphaMask: (): SvgAlphaMaskEntry => ({ status: "ready", mask }),
    };

    expect(
      pickCanvasTargetFromStack([line, parent], 212, 200, window, {
        ...baseOpts,
        canvasScale: 1,
      }),
    ).toBe(parent);
    expect(
      pickCanvasTargetFromStack([line, parent], 212, 200, window, {
        ...baseOpts,
        canvasScale: 0.25,
      }),
    ).toBe(line);
  });

  it("keeps containers with visible ::before/::after surfaces selectable", () => {
    const parent = document.createElement("div");
    const paintedPseudoOverlay = document.createElement("div");
    paintedPseudoOverlay.style.position = "absolute";
    paintedPseudoOverlay.appendChild(document.createElement("div"));

    const textPseudoOverlay = document.createElement("div");
    textPseudoOverlay.style.position = "absolute";
    textPseudoOverlay.appendChild(document.createElement("div"));

    vi.mocked(window.getComputedStyle).mockImplementation((elt, pseudo) => {
      if (elt === paintedPseudoOverlay && pseudo === "::before") {
        return {
          ...realGetComputedStyle(elt),
          content: '""',
          backgroundColor: "rgb(255, 255, 255)",
        } as CSSStyleDeclaration;
      }
      if (elt === textPseudoOverlay && pseudo === "::after") {
        return {
          ...realGetComputedStyle(elt),
          content: '"NEW"',
        } as CSSStyleDeclaration;
      }
      if (pseudo) {
        return { content: "none" } as CSSStyleDeclaration;
      }
      return realGetComputedStyle(elt);
    });

    expect(
      pickCanvasTargetFromStack([paintedPseudoOverlay, parent], 10, 10, window, {
        isCanvasOverlay: () => false,
      }),
    ).toBe(paintedPseudoOverlay);
    expect(
      pickCanvasTargetFromStack([textPseudoOverlay, parent], 10, 10, window, {
        isCanvasOverlay: () => false,
      }),
    ).toBe(textPseudoOverlay);
  });

  it("retries failed SVG mask loads after the cooldown expires", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("transient network failure"));

    const url = "https://cdn.example.com/flaky.svg";
    expect(getOrLoadSvgAlphaMask(url, 300, 300).status).toBe("loading");
    await vi.waitFor(() => {
      expect(getOrLoadSvgAlphaMask(url, 300, 300).status).toBe("error");
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Within cooldown: returns cached error without re-fetching.
    expect(getOrLoadSvgAlphaMask(url, 300, 300).status).toBe("error");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // After 10s cooldown: retries loading.
    vi.advanceTimersByTime(10_000);
    expect(getOrLoadSvgAlphaMask(url, 300, 300).status).toBe("loading");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
