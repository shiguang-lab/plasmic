import {
  applySvgIdAttribute,
  classifyDirectAsset,
  detectImageFormatFromBytes,
  isSvgMimeOrUrl,
  sanitizeRelativeExportPath,
} from "@/wab/client/components/sidebar-tabs/web-layer-export";

describe("web-layer-export", () => {
  it("recognizes SVG URLs and data URIs", () => {
    expect(isSvgMimeOrUrl("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")).toBe(true);
    expect(isSvgMimeOrUrl("https://cdn.example.com/icons/logo.svg?v=2")).toBe(true);
    expect(isSvgMimeOrUrl("https://cdn.example.com/photo.png")).toBe(false);
  });

  it("detects binary image formats from MIME hints and magic bytes", () => {
    expect(
      detectImageFormatFromBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    ).toBe("png");
    expect(detectImageFormatFromBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpeg");
    expect(
      detectImageFormatFromBytes(
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
      ),
    ).toBe("webp");
    expect(detectImageFormatFromBytes(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>"))).toBe("svg");
    expect(detectImageFormatFromBytes(new Uint8Array([1, 2, 3]), "image/png; charset=utf-8")).toBe("png");
  });

  it("sanitizes nested folder paths and prevents path traversal", () => {
    expect(sanitizeRelativeExportPath("icons/home@2x", "png")).toBe("icons/home@2x.png");
    expect(sanitizeRelativeExportPath("../evil:dir/card.png", "webp")).toBe("evil-dir/card.webp");
    expect(sanitizeRelativeExportPath("banner", "jpeg")).toBe("banner.jpg");
  });

  it("classifies pure SVG, pure image, wrapped icons, and decorated DOM nodes accurately", () => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("fill", "currentColor");
    svg.appendChild(path);
    svg.style.color = "rgb(10, 20, 30)";
    document.body.appendChild(svg);
    const svgKind = classifyDirectAsset(svg, window);
    expect(svgKind.kind).toBe("inline-svg");
    if (svgKind.kind === "inline-svg") {
      expect(svgKind.svg).toContain('xmlns="http://www.w3.org/2000/svg"');
      expect(svgKind.svg).toContain('fill="rgb(10, 20, 30)"');
    }

    const wrapper = document.createElement("div");
    const innerSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    wrapper.appendChild(innerSvg);
    document.body.appendChild(wrapper);
    expect(classifyDirectAsset(wrapper, window).kind).toBe("inline-svg");

    const svgImg = document.createElement("img");
    svgImg.setAttribute("src", "https://cdn.example.com/icon.svg");
    document.body.appendChild(svgImg);
    expect(classifyDirectAsset(svgImg, window).kind).toBe("svg-url");

    const rawImg = document.createElement("img");
    rawImg.setAttribute("src", "https://cdn.example.com/photo.jpg");
    document.body.appendChild(rawImg);
    expect(classifyDirectAsset(rawImg, window).kind).toBe("image");

    const roundedImg = document.createElement("img");
    roundedImg.setAttribute("src", "https://cdn.example.com/avatar.png");
    roundedImg.style.borderRadius = "12px";
    document.body.appendChild(roundedImg);
    expect(classifyDirectAsset(roundedImg, window).kind).toBe("dom");

    const card = document.createElement("div");
    card.appendChild(document.createElement("img"));
    card.appendChild(document.createTextNode("Title"));
    document.body.appendChild(card);
    expect(classifyDirectAsset(card, window).kind).toBe("dom");

    svg.remove();
    wrapper.remove();
    svgImg.remove();
    rawImg.remove();
    roundedImg.remove();
    card.remove();
  });

  it("handles SVG id attributes while preserving referenced defs ids", () => {
    const sample =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><linearGradient id="grad1"/></defs><rect id="unused" fill="url(#grad1)"/></svg>';
    const stripped = applySvgIdAttribute(sample, { includeId: false });
    expect(stripped).toContain('id="grad1"');
    expect(stripped).not.toContain('id="unused"');

    const withRootId = applySvgIdAttribute(sample, {
      includeId: true,
      layerName: "Hero / Icon",
    });
    expect(withRootId).toContain('<svg id="Hero_Icon"');
    expect(withRootId).toContain('id="unused"');
  });
});
