import { stripRootSvgLayoutStyles } from "@/wab/client/operations/html-to-tpl";
import { describe, expect, it } from "vitest";

describe("stripRootSvgLayoutStyles", () => {
  it("strips host-layout styles from the root <svg> and removes empty style attribute", () => {
    const input =
      '<svg xmlns="http://www.w3.org/2000/svg" width="66" height="1702" viewBox="0 0 66 1702" style="position:absolute;left:430px;top:344px;z-index:900;margin-top:4px;transform:translateX(-50%)"><path d="M9 9h41" stroke="#DC4A38" style="transform:translate(2px, 3px)"/></svg>';
    const output = stripRootSvgLayoutStyles(input);

    const doc = new DOMParser().parseFromString(output, "image/svg+xml");
    const root = doc.documentElement;
    expect(root.getAttribute("style")).toBeNull();
    expect(root.getAttribute("width")).toBe("66");
    expect(root.getAttribute("height")).toBe("1702");
    expect(root.getAttribute("viewBox")).toBe("0 0 66 1702");
    // Child element styles must stay untouched.
    expect(doc.querySelector("path")?.getAttribute("style")).toBe(
      "transform:translate(2px, 3px)",
    );
  });

  it("preserves visual SVG styles on the root element while removing layout styles", () => {
    const input =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" style="position: absolute; inset: 0px; flex-shrink: 0; grid-area: 1 / 1; align-self: center; justify-self: start; place-self: end; float: left; clear: both; order: 2; width: 100px; height: 100px; overflow: visible; opacity: 0.8; color: #333; filter: drop-shadow(0 2px 4px #000)"><circle cx="50" cy="50" r="10"/></svg>';
    const output = stripRootSvgLayoutStyles(input);

    const doc = new DOMParser().parseFromString(output, "image/svg+xml");
    const style = doc.documentElement.getAttribute("style") ?? "";
    expect(style).not.toMatch(/position|inset|flex|grid|align-self|justify-self|place-self|float|clear|order/);
    expect(style).toContain("width:100px");
    expect(style).toContain("height:100px");
    expect(style).toContain("overflow:visible");
    expect(style).toContain("opacity:0.8");
    expect(style).toContain("color:#333");
    expect(style).toContain("filter:drop-shadow(0 2px 4px #000)");
  });

  it("returns input unchanged when there are no layout styles, no style attribute, or invalid XML", () => {
    const plain = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>';
    expect(stripRootSvgLayoutStyles(plain)).toBe(plain);

    const visualOnly =
      '<svg xmlns="http://www.w3.org/2000/svg" style="overflow: visible; opacity: 0.5"/>';
    expect(stripRootSvgLayoutStyles(visualOnly)).toBe(visualOnly);

    const invalid = "<svg><unclosed></svg>";
    expect(stripRootSvgLayoutStyles(invalid)).toBe(invalid);
  });

  it("handles semicolons inside url()/quotes, vendor prefixes, and SVGs without xmlns", () => {
    const input =
      '<svg width="40" height="40" viewBox="0 0 40 40" style="position: absolute; -webkit-transform: translateX(4px); background-image: url(data:image/svg+xml;base64,PHN2Zz4=); opacity: 0.9"><rect width="40" height="40"/></svg>';
    const output = stripRootSvgLayoutStyles(input);

    const doc = new DOMParser().parseFromString(output, "image/svg+xml");
    const style = doc.documentElement.getAttribute("style") ?? "";
    expect(style).not.toMatch(/position|transform/);
    expect(style).toContain(
      "background-image:url(data:image/svg+xml;base64,PHN2Zz4=)",
    );
    expect(style).toContain("opacity:0.9");
  });

  it("handles CSS comments, individual transform properties, custom props, and preserves transform-box", () => {
    const input =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" style="/* note: keep; this */ position: absolute !important; translate: 10px 20px; rotate: 15deg; scale: 1.5; perspective: 400px; --stroke-color: #f00; transform-box: fill-box; opacity: 1"><circle cx="10" cy="10" r="5"/></svg>';
    const output = stripRootSvgLayoutStyles(input);

    const doc = new DOMParser().parseFromString(output, "image/svg+xml");
    const style = doc.documentElement.getAttribute("style") ?? "";
    expect(style).not.toMatch(/position|translate|rotate|scale|perspective/);
    expect(style).toContain("--stroke-color: #f00");
    expect(style).toContain("transform-box:fill-box");
    expect(style).toContain("opacity:1");
  });
});
