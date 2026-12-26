import {
  styleForBlendMixin,
  styleForCornerMixin,
  styleForDefaultShapeMixin,
  styleForLayoutMixinAndConstraintMixin,
  styleForRectangleCornerMixin,
  styleForTextNode,
  styleForTextRun,
} from "@/wab/client/figma-importer/styles";
import { parseCss } from "@/wab/shared/css";
import type { CSSProperties } from "react";

describe("figma-importer styles", () => {
  it("keeps ABSOLUTE auto-layout children absolutely positioned while siblings stay in flex flow", () => {
    const parent = {
      id: "parent",
      type: "FRAME",
      name: "Aviso",
      width: 335,
      height: 36,
      layoutMode: "HORIZONTAL",
      children: [],
    } as any;
    const background = {
      id: "bg",
      type: "RECTANGLE",
      name: "Bg",
      parent,
      x: 0,
      y: 0,
      width: 335,
      height: 36,
      rotation: 0,
      relativeTransform: [
        [1, 0, 0],
        [0, 1, 0],
      ],
      layoutAlign: "INHERIT",
      layoutPositioning: "ABSOLUTE",
      layoutGrow: 0,
      layoutSizingHorizontal: "FIXED",
      layoutSizingVertical: "FIXED",
      constraints: { horizontal: "STRETCH", vertical: "STRETCH" },
    } as any;
    const label = {
      ...background,
      id: "label",
      name: "Label",
      width: 120,
      height: 18,
      layoutPositioning: "AUTO",
      constraints: { horizontal: "MIN", vertical: "MIN" },
    };

    expect(styleForLayoutMixinAndConstraintMixin(background)).toMatchObject({
      position: "absolute",
      top: "0px",
      left: "0px",
      right: "0px",
      bottom: "0px",
    });
    expect(styleForLayoutMixinAndConstraintMixin(label)).toMatchObject({
      position: "relative",
      width: "120px",
      height: "18px",
    });
  });

  it("emits valid CSS for zero-height linear gradients instead of NaN%", () => {
    const node = {
      type: "RECTANGLE",
      name: "Subtract 62",
      width: 100,
      height: 0,
      fills: [
        {
          type: "GRADIENT_LINEAR",
          visible: true,
          gradientTransform: [
            [0, 1, 0],
            [-1, 0, 1],
          ],
          gradientStops: [
            { position: 0, color: { r: 1, g: 0.99, b: 0.98, a: 1 } },
            { position: 1, color: { r: 0.98, g: 0.97, b: 0.95, a: 1 } },
          ],
        },
      ],
    } as unknown as Parameters<typeof styleForDefaultShapeMixin>[0];

    const style = styleForDefaultShapeMixin(node, new Map()) as CSSProperties;
    expect(style?.background).toBeDefined();
    expect(style.background).not.toContain("NaN");
    expect(() =>
      parseCss(style.background as string, { startRule: "background" }),
    ).not.toThrow();
  });

  it("computes upward linear-gradient angles/stops accurately and multiplies paint opacity", () => {
    const node = {
      type: "RECTANGLE",
      name: "Card",
      width: 335,
      height: 374,
      opacity: 1,
      blendMode: "PASS_THROUGH",
      effects: [],
      strokes: [],
      strokeWeight: 1,
      fills: [
        {
          type: "GRADIENT_LINEAR",
          visible: true,
          opacity: 0.5,
          gradientTransform: [
            [-0.012, -1, 1.005],
            [1, -0.004, 0.063],
          ],
          gradientStops: [
            { position: 0, color: { r: 1, g: 1, b: 1, a: 0 } },
            { position: 1, color: { r: 0.89, g: 1, b: 0.94, a: 0.8 } },
          ],
        },
      ],
    } as unknown as Parameters<typeof styleForDefaultShapeMixin>[0];

    const style = styleForDefaultShapeMixin(node, new Map()) as CSSProperties;
    const bg = style.background as string;
    expect(bg).toContain("linear-gradient(-0.21deg,");
    expect(bg).toMatch(/0\.\d+%,.*99\.\d+%/);
    expect(bg).toContain("0.4)");
  });

  it("fixes LAYER_BLUR px units, shadow spread, single-side/dashed borders, zero corner overrides, and visible text fills", () => {
    expect(
      styleForBlendMixin({
        type: "RECTANGLE",
        opacity: 1,
        blendMode: "PASS_THROUGH",
        effects: [
          {
            type: "LAYER_BLUR",
            visible: true,
            radius: 4,
          },
          {
            type: "DROP_SHADOW",
            visible: true,
            radius: 6,
            spread: 2,
            offset: { x: 0, y: 2 },
            color: { r: 0, g: 0, b: 0, a: 0.25 },
          },
        ],
      } as any),
    ).toEqual(
      expect.arrayContaining([
        { filter: "blur(4px)" },
        { boxShadow: "0px 2px 6px 2px rgba(0, 0, 0, 0.25)" },
      ]),
    );

    const divider = {
      type: "RECTANGLE",
      width: 100,
      height: 20,
      opacity: 1,
      blendMode: "PASS_THROUGH",
      effects: [],
      fills: [],
      strokeWeight: 1,
      strokeTopWeight: 0,
      strokeRightWeight: 0,
      strokeBottomWeight: 1,
      strokeLeftWeight: 0,
      strokeAlign: "INSIDE",
      strokes: [
        { type: "SOLID", visible: true, opacity: 1, color: { r: 0, g: 0, b: 0 } },
      ],
    } as any;
    expect(styleForDefaultShapeMixin(divider, new Map())).toMatchObject({
      boxShadow: "inset 0px -1px 0px 0px rgba(0, 0, 0, 1)",
    });

    const centeredRect = {
      ...divider,
      strokeWeight: 2,
      strokeTopWeight: undefined,
      strokeRightWeight: undefined,
      strokeBottomWeight: undefined,
      strokeLeftWeight: undefined,
      strokeAlign: "CENTER",
      strokes: [
        { type: "SOLID", visible: true, opacity: 1, color: { r: 0.18, g: 0.38, b: 0.32 } },
      ],
    } as any;
    const centeredStyle = styleForDefaultShapeMixin(centeredRect, new Map()) as CSSProperties;
    expect(centeredStyle).toMatchObject({
      outlineWidth: "2px",
      outlineStyle: "solid",
      outlineColor: "rgba(46, 97, 82, 1)",
      outlineOffset: "-1px",
    });
    expect(centeredStyle.boxShadow).toBe("");

    const dashed = {
      ...divider,
      strokeTopWeight: 1,
      dashPattern: [4, 4],
    };
    expect(styleForDefaultShapeMixin(dashed, new Map())).toMatchObject({
      borderTopWidth: "1px",
      borderTopStyle: "dashed",
      borderBottomWidth: "1px",
      borderBottomStyle: "dashed",
    });

    const cornerNode = {
      type: "RECTANGLE",
      cornerRadius: 12,
      topLeftRadius: 12,
      topRightRadius: 0,
      bottomLeftRadius: 12,
      bottomRightRadius: 12,
    } as any;
    expect({
      ...styleForCornerMixin(cornerNode),
      ...styleForRectangleCornerMixin(cornerNode),
    }).toMatchObject({
      borderTopLeftRadius: "12px",
      borderTopRightRadius: "0px",
    });

    const textStyle = styleForTextNode({
      type: "TEXT",
      fontSize: 14,
      textAlignHorizontal: "LEFT",
      textAutoResize: "WIDTH_AND_HEIGHT",
      fills: [
        {
          type: "GRADIENT_LINEAR",
          visible: false,
          gradientStops: [],
        },
        {
          type: "SOLID",
          visible: true,
          opacity: 1,
          color: { r: 0.1, g: 0.2, b: 0.3 },
        },
      ],
    } as any) as CSSProperties;
    expect(textStyle.color).toBe("rgba(26, 51, 77, 1)");
    expect(textStyle.background).toBeUndefined();
    expect(
      styleForTextRun({
        fontSize: 18,
        fontName: { family: "Lato", style: "Bold" },
      }),
    ).toEqual({
      fontSize: "18px",
      fontFamily: "Lato",
      fontWeight: 700,
    });
    expect(
      styleForTextRun({
        fontSize: 14,
        fontName: { family: "Roboto", style: "Bold Italic" },
      }),
    ).toEqual({
      fontSize: "14px",
      fontFamily: "Roboto",
      fontWeight: 700,
      fontStyle: "italic",
    });
    expect(
      styleForTextRun({
        fontName: { family: "Inter", style: "Medium Oblique" },
      }),
    ).toEqual({
      fontFamily: "Inter",
      fontWeight: 500,
      fontStyle: "italic",
    });
  });

  it("keeps high percentage precision on SCALE constraints so large parents stay pixel-aligned", () => {
    const parent = {
      id: "section",
      type: "FRAME",
      name: "Section",
      width: 2844,
      height: 2324,
      layoutMode: "NONE",
      children: [],
    } as any;
    const screen = {
      id: "screen",
      type: "FRAME",
      name: "Screen",
      parent,
      x: 1261,
      y: 254,
      width: 375,
      height: 812,
      relativeTransform: [
        [1, 0, 1261],
        [0, 1, 254],
      ],
      constraints: { horizontal: "SCALE", vertical: "SCALE" },
    } as any;

    const style = styleForLayoutMixinAndConstraintMixin(screen);
    expect(style.left).toBe("44.338959%");
    expect(style.width).toBe("13.185654%");
    expect(style.top).toBe("10.929432%");
    expect(style.height).toBe("34.939759%");

    const minMaxChild = {
      id: "amount",
      type: "FRAME",
      name: "Amount",
      parent: {
        id: "row",
        type: "FRAME",
        layoutMode: "HORIZONTAL",
        children: [],
      },
      x: 183,
      y: 0,
      width: 112,
      height: 46,
      minWidth: 112,
      maxHeight: 80,
      layoutPositioning: "AUTO",
      relativeTransform: [
        [1, 0, 183],
        [0, 1, 0],
      ],
      constraints: { horizontal: "MIN", vertical: "MIN" },
    } as any;
    expect(styleForLayoutMixinAndConstraintMixin(minMaxChild)).toMatchObject({
      position: "relative",
      minWidth: "112px",
      maxHeight: "80px",
    });
  });

  it("uses box-shadow for opaque clipped frames with text/vector children, and keeps drop-shadow otherwise", () => {
    const shadowEffect = {
      type: "DROP_SHADOW",
      visible: true,
      radius: 15,
      spread: 0,
      offset: { x: 0, y: 5 },
      color: { r: 0.15, g: 0.29, b: 0.52, a: 0.12 },
    };
    const opaqueFill = {
      type: "SOLID",
      visible: true,
      opacity: 1,
      blendMode: "NORMAL",
      color: { r: 1, g: 1, b: 1, a: 1 },
    };
    const baseFrame = {
      type: "FRAME",
      opacity: 1,
      blendMode: "PASS_THROUGH",
      isMask: false,
      clipsContent: true,
      overflowDirection: "NONE",
      fills: [opaqueFill],
      effects: [shadowEffect],
      children: [{ type: "TEXT" }],
    };

    expect(styleForBlendMixin(baseFrame as any)).toEqual(
      expect.arrayContaining([
        { boxShadow: "0px 5px 15px 0px rgba(38, 74, 133, 0.12)" },
      ]),
    );

    // Semi-transparent fill must keep drop-shadow so child alpha shapes are shadowed properly.
    expect(
      styleForBlendMixin({
        ...baseFrame,
        fills: [{ ...opaqueFill, opacity: 0.9 }],
      } as any),
    ).toEqual(
      expect.arrayContaining([
        { filter: "drop-shadow(0px 5px 7.5px rgba(38, 74, 133, 0.12))" },
      ]),
    );

    // Unclipped frame with TEXT child must keep drop-shadow so overflowing content keeps its shadow.
    expect(
      styleForBlendMixin({
        ...baseFrame,
        clipsContent: false,
      } as any),
    ).toEqual(
      expect.arrayContaining([
        { filter: "drop-shadow(0px 5px 7.5px rgba(38, 74, 133, 0.12))" },
      ]),
    );

    // Frame with visible LAYER_BLUR must keep drop-shadow.
    expect(
      styleForBlendMixin({
        ...baseFrame,
        effects: [
          shadowEffect,
          { type: "LAYER_BLUR", visible: true, radius: 4 },
        ],
      } as any),
    ).toEqual(
      expect.arrayContaining([
        { filter: "drop-shadow(0px 5px 7.5px rgba(38, 74, 133, 0.12))" },
      ]),
    );

    // Frame with visible OUTSIDE or CENTER stroke must keep drop-shadow.
    for (const strokeAlign of ["OUTSIDE", "CENTER"]) {
      expect(
        styleForBlendMixin({
          ...baseFrame,
          strokeAlign,
          strokes: [{ type: "SOLID", visible: true, color: { r: 0, g: 0, b: 0, a: 1 } }],
        } as any),
      ).toEqual(
        expect.arrayContaining([
          { filter: "drop-shadow(0px 5px 7.5px rgba(38, 74, 133, 0.12))" },
        ]),
      );
    }

    // INSIDE stroke stays inside the border-box, so box-shadow remains exact.
    expect(
      styleForBlendMixin({
        ...baseFrame,
        strokeAlign: "INSIDE",
        strokes: [{ type: "SOLID", visible: true, color: { r: 0, g: 0, b: 0, a: 1 } }],
      } as any),
    ).toEqual(
      expect.arrayContaining([
        { boxShadow: "0px 5px 15px 0px rgba(38, 74, 133, 0.12)" },
      ]),
    );
  });
});
