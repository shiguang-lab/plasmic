import {
  applySvgIdAttribute,
  classifyDirectAsset,
  detectImageFormatFromBytes,
  inlineAndDedupeSvgImages,
  isSvgMimeOrUrl,
  sanitizeRelativeExportPath,
  serializeDomElementToSvg,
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

  it("serializes gradients, sprite crops, multi-line tspans, and skips spacer imgs", () => {
    const root = document.createElement("div");
    root.style.width = "200px";
    root.style.height = "120px";
    root.style.backgroundColor = "rgb(255, 255, 255)";
    root.style.backgroundImage =
      "linear-gradient(135deg, rgb(25, 61, 112) 0%, rgb(16, 45, 83) 100%)";
    root.style.borderRadius = "8px";
    root.style.overflow = "hidden";

    const sprite = document.createElement("div");
    sprite.style.backgroundImage = "url(https://example.test/sheet.png)";
    sprite.style.backgroundSize = "433px 433px";
    sprite.style.backgroundPosition = "-119px -118px";
    root.appendChild(sprite);

    const spacer = document.createElement("img");
    spacer.className = "__wab_img-spacer-svg";
    spacer.setAttribute("src", "data:image/svg+xml;base64,AAA");
    root.appendChild(spacer);

    const label = document.createElement("span");
    label.style.color = "rgb(255, 255, 255)";
    label.style.fontSize = "16px";
    label.appendChild(document.createTextNode("第一行\n第二行"));
    root.appendChild(label);
    document.body.appendChild(root);

    const makeRect = (left: number, top: number, width: number, height: number) => ({
      left, top, right: left + width, bottom: top + height, width, height,
      x: left, y: top, toJSON: () => ({}),
    });
    const origGetRect = Element.prototype.getBoundingClientRect;
    const origRangeRects = Range.prototype.getClientRects;
    const origComputed = window.getComputedStyle;
    window.getComputedStyle = ((el: Element, pseudo?: string | null) => {
      const cs = origComputed.call(window, el, pseudo);
      if (el === root) {
        return new Proxy(cs, {
          get(target, prop) {
            if (prop === "backgroundImage") {
              return "linear-gradient(135deg, rgb(25, 61, 112) 0%, rgb(16, 45, 83) 100%)";
            }
            const val = Reflect.get(target, prop, target);
            return typeof val === "function" ? val.bind(target) : val;
          },
        });
      }
      return cs;
    }) as typeof window.getComputedStyle;
    Element.prototype.getBoundingClientRect = function () {
      if (this === root) return makeRect(0, 0, 200, 120);
      if (this === sprite) return makeRect(100, 10, 88, 88);
      return makeRect(12, 60, 120, 40);
    };
    Range.prototype.getClientRects = function () {
      const list =
        this.endOffset - this.startOffset === 1
          ? [this.startOffset < 3 ? makeRect(12, 60, 16, 18) : makeRect(12, 82, 16, 18)]
          : [makeRect(12, 60, 100, 18), makeRect(12, 82, 100, 18)];
      return list as unknown as DOMRectList;
    };
    try {
      const res = serializeDomElementToSvg(root, { win: window });
      expect(res.width).toBe(200);
      expect(res.height).toBe(120);
      expect(res.svg).toContain('<linearGradient id="domgrad_0"');
      expect(res.svg).toContain('fill="url(#domgrad_0)"');
      expect(res.svg).toContain(
        '<clipPath id="domclip_1"><rect x="100" y="10" width="88" height="88"/></clipPath>',
      );
      expect(res.svg).toContain(
        '<image href="https://example.test/sheet.png" x="-19" y="-108" width="433" height="433" preserveAspectRatio="none"/>',
      );
      expect(res.svg).not.toContain("data:image/svg+xml;base64,AAA");
      expect(res.svg).toContain('<tspan x="12" y="73.6">第一行</tspan>');
      expect(res.svg).toContain('<tspan x="12" y="95.6">第二行</tspan>');
    } finally {
      window.getComputedStyle = origComputed;
      Element.prototype.getBoundingClientRect = origGetRect;
      Range.prototype.getClientRects = origRangeRects;
      root.remove();
    }
  });

  it("inlines and deduplicates repeated SVG image hrefs", async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50">' +
      '<image href="https://example.test/a.png" x="0" y="0" width="50" height="50"/>' +
      '<image href="https://example.test/a.png" x="50" y="0" width="50" height="50"/>' +
      "</svg>";
    const payload = new Uint8Array(300).fill(7);
    const out = await inlineAndDedupeSvgImages(svg, {
      fetchAsset: async () => ({ bytes: payload, mime: "image/png" }),
    });
    expect(out).not.toContain("https://example.test/a.png");
    expect(out).toContain('id="domimg_0"');
    expect((out.match(/<use href="#domimg_0"/g) ?? []).length).toBe(2);
  });
});
