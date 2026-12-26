import { getTokenVarName, mkStyleToken } from "@/wab/commons/StyleToken";
import { createSite } from "@/wab/shared/core/sites";
import {
  genTokenVarDataWithVariants,
  preferShorthand,
  promoteOpaqueDropShadowToBoxShadow,
} from "@/wab/shared/core/styles";
import { toFinalToken } from "@/wab/shared/core/tokens";

it("emits system-ui for a font token with a platform alias", () => {
  const token = mkStyleToken({
    name: "Body",
    type: "FontFamily",
    value: "-apple-system",
  });
  const site = createSite({ styleTokens: [token] });
  const [base] = genTokenVarDataWithVariants(toFinalToken(token, site), site);
  expect(base.varRule).toBe(`${getTokenVarName(token)}: system-ui`);
  expect(token.value).toBe("-apple-system");
});

describe("preferShorthand", () => {
  it("should output shorthand notation", () => {
    const input = new Map<string, string>([
      ["border-top-left-radius", "3px"],
      ["border-top-right-radius", "3px"],
      ["border-bottom-left-radius", "3px"],
      ["border-bottom-right-radius", "3px"],
    ]);
    const expected = new Map<string, string>([["border-radius", "3px"]]);
    expect(preferShorthand(input)).toEqual(expected);
  });
  it("should output shorthand notation", () => {
    const input = new Map<string, string>([
      ["padding-top", "25px"],
      ["padding-right", "50px"],
      ["padding-bottom", "25px"],
      ["padding-left", "50px"],
    ]);
    const expected = new Map<string, string>([["padding", "25px 50px"]]);
    expect(preferShorthand(input)).toEqual(expected);
  });
  it("should output shorthand notation", () => {
    const input = new Map<string, string>([
      ["padding-top", "25px"],
      ["padding-right", "50px"],
      ["padding-bottom", "75px"],
      ["padding-left", "50px"],
    ]);
    const expected = new Map<string, string>([["padding", "25px 50px 75px"]]);
    expect(preferShorthand(input)).toEqual(expected);
  });
  it("should output shorthand notation", () => {
    const input = new Map<string, string>([
      ["margin-top", "25px"],
      ["margin-right", "50px"],
      ["margin-bottom", "75px"],
      ["margin-left", "100px"],
    ]);
    const expected = new Map<string, string>([
      ["margin", "25px 50px 75px 100px"],
    ]);
    expect(preferShorthand(input)).toEqual(expected);
  });
  it("should output shorthand notation", () => {
    const input = new Map<string, string>([
      ["border-left-width", "1px"],
      ["border-left-style", "solid"],
      ["border-left-color", "red"],
    ]);
    const expected = new Map<string, string>([
      ["border-left", "1px solid red"],
    ]);
    expect(preferShorthand(input)).toEqual(expected);
  });
  it("should output shorthand notation", () => {
    const input = new Map<string, string>([
      ["border-left-width", "1px"],
      ["border-left-style", "solid"],
      ["border-left-color", "red"],
      ["border-right-width", "1px"],
      ["border-right-style", "solid"],
      ["border-right-color", "red"],
      ["border-top-width", "1px"],
      ["border-top-style", "solid"],
      ["border-top-color", "red"],
      ["border-bottom-width", "1px"],
      ["border-bottom-style", "solid"],
      ["border-bottom-color", "red"],
    ]);
    const expected = new Map<string, string>([["border", "1px solid red"]]);
    expect(preferShorthand(input)).toEqual(expected);
  });
  it("should output shorthand notation", () => {
    const input = new Map<string, string>([
      ["border-left-width", "1px"],
      ["border-right-width", "1px"],
      ["border-top-width", "1px"],
      ["border-bottom-width", "1px"],
    ]);
    const expected = new Map<string, string>([["border-width", "1px"]]);
    expect(preferShorthand(input)).toEqual(expected);
  });
});

describe("promoteOpaqueDropShadowToBoxShadow", () => {
  it("promotes a single drop-shadow on an opaque clipped box to box-shadow", () => {
    const m = new Map<string, string>([
      ["background", "rgb(252, 253, 255)"],
      ["overflow", "hidden"],
      ["border-radius", "24px"],
      ["filter", "drop-shadow(0px 5px 7.5px rgba(38, 74, 133, 0.12))"],
    ]);
    promoteOpaqueDropShadowToBoxShadow(m);
    expect(m.has("filter")).toBe(false);
    expect(m.get("box-shadow")).toBe("0px 5px 15px rgba(38, 74, 133, 0.12)");
  });

  it("supports color-first syntax and resolves background color tokens", () => {
    const m = new Map<string, string>([
      ["background-color", "var(--token-surface)"],
      ["overflow-x", "hidden"],
      ["overflow-y", "clip"],
      ["filter", "drop-shadow(rgba(23, 55, 95, 0.03) 0px 6px 10px)"],
    ]);
    const resolve: NonNullable<
      Parameters<typeof promoteOpaqueDropShadowToBoxShadow>[1]
    > = (val) => (val === "var(--token-surface)" ? "#ffffff" : val) as ReturnType<typeof resolve>;
    promoteOpaqueDropShadowToBoxShadow(m, resolve);
    expect(m.has("filter")).toBe(false);
    expect(m.get("box-shadow")).toBe("0px 6px 20px rgba(23, 55, 95, 0.03)");
  });

  it("leaves non-equivalent drop-shadows untouched", () => {
    const cases: Map<string, string>[] = [
      // semi-transparent background
      new Map([
        ["background", "rgba(255, 255, 255, 0.933)"],
        ["overflow", "hidden"],
        ["filter", "drop-shadow(0px 4px 6px rgba(0, 0, 0, 0.1))"],
      ]),
      // unclipped children
      new Map([
        ["background", "#ffffff"],
        ["overflow", "visible"],
        ["filter", "drop-shadow(0px 4px 6px rgba(0, 0, 0, 0.1))"],
      ]),
      // existing box-shadow
      new Map([
        ["background", "#ffffff"],
        ["overflow", "hidden"],
        ["box-shadow", "0px 1px 2px rgba(0, 0, 0, 0.05)"],
        ["filter", "drop-shadow(0px 4px 6px rgba(0, 0, 0, 0.1))"],
      ]),
      // chained filters
      new Map([
        ["background", "#ffffff"],
        ["overflow", "hidden"],
        ["filter", "drop-shadow(0px 4px 6px #000) blur(2px)"],
      ]),
      // non-border-box background-clip
      new Map([
        ["background", "#ffffff"],
        ["background-clip", "padding-box"],
        ["overflow", "hidden"],
        ["filter", "drop-shadow(0px 4px 6px #000)"],
      ]),
      // clip-path present
      new Map([
        ["background", "#ffffff"],
        ["overflow", "hidden"],
        ["clip-path", "circle(50%)"],
        ["filter", "drop-shadow(0px 4px 6px #000)"],
      ]),
      // outline present (not clipped by overflow: hidden)
      new Map([
        ["background", "#ffffff"],
        ["overflow", "hidden"],
        ["outline", "2px solid red"],
        ["filter", "drop-shadow(0px 4px 6px #000)"],
      ]),
      // outline-style present
      new Map([
        ["background", "#ffffff"],
        ["overflow", "hidden"],
        ["outline-style", "solid"],
        ["filter", "drop-shadow(0px 4px 6px #000)"],
      ]),
      // border-image present
      new Map([
        ["background", "#ffffff"],
        ["overflow", "hidden"],
        ["border-image", "linear-gradient(red, blue) 1"],
        ["filter", "drop-shadow(0px 4px 6px #000)"],
      ]),
      // conflicting transparent background shorthand
      new Map([
        ["background-color", "#ffffff"],
        ["background", "transparent"],
        ["overflow", "hidden"],
        ["filter", "drop-shadow(0px 4px 6px #000)"],
      ]),
      // percentage blur not valid/scalable as box-shadow blur
      new Map([
        ["background", "#ffffff"],
        ["overflow", "hidden"],
        ["filter", "drop-shadow(0px 4px 5% #000)"],
      ]),
    ];
    for (const m of cases) {
      const origFilter = m.get("filter");
      promoteOpaqueDropShadowToBoxShadow(m);
      expect(m.get("filter")).toBe(origFilter);
    }
  });
});
