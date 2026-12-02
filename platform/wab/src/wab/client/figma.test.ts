import {
  createSiteOps,
  getFigmaFilesIds,
  getTestFigmaData,
} from "@/wab/__testonly__/figma";
import { fakeAppCtx, fakeStudioCtx } from "@/wab/client/__testonly__/fake-init-ctx";
import * as domUtils from "@/wab/client/dom-utils";
import {
  denormalizeFigmaData,
  insertFigmaPages,
  tplNodeFromFigmaData,
} from "@/wab/client/figma";
import {
  uploadFigmaImages,
  uploadNodeImages,
} from "@/wab/client/figma-importer/assets";
import { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import {
  createTplMgr,
  createVariantTplMgr,
} from "@/wab/shared/__testonly__/site-tests-utils";
import { Bundler } from "@/wab/shared/bundler";
import * as common from "@/wab/shared/common";
import { toVarName } from "@/wab/shared/codegen/util";
import { createSite } from "@/wab/shared/core/sites";
import { isMixedArena } from "@/wab/shared/Arenas";
import { isPageComponent } from "@/wab/shared/core/components";
import { ensureKnownArenaFrame, isKnownRawText, isKnownStyleMarker, isKnownTplTag } from "@/wab/shared/model/classes";
vi.mock("@/wab/client/components/coding/FullCodeEditor.tsx", () => ({
  FullCodeEditor: () => null,
  CodePreview: () => null,
}));

describe("Figma module", function () {
  describe("tplNodeFromFigmaData", function () {
    const ids = getFigmaFilesIds();
    /**
     * Each id represents a test case to be checked.
     *
     * A test case is defined by:
     *  `id`-figdata.json:
     *    This is the data is obtained by running the plugin figma to code and is
     *    what is going to be passed to `tplNodeFromFigmaData`.
     */

    ids.forEach((id) => {
      it(`convert ${id}`, async () => {
        // Create mock elements
        let uid = 1;
        vi.spyOn(common, "mkShortId").mockImplementation(() => String(++uid));
        vi.spyOn(common, "mkUuid").mockImplementation(() => String(++uid));
        vi.spyOn(domUtils, "maybeUploadImage").mockImplementation(
          async (_, img, type: any, file) => {
            await img.tryDownscale();
            return {
              imageResult: img,
              opts: {
                type: type,
                name: file instanceof File ? file?.name : file,
              },
            };
          },
        );
        const site = createSite();
        const tplMgr = createTplMgr(site);
        const vtm = createVariantTplMgr(site, tplMgr);
        const siteOps = createSiteOps(tplMgr);
        const { appCtx } = fakeAppCtx();

        const figmaData = getTestFigmaData(id);
        const uploadedImages = await uploadFigmaImages(
          figmaData,
          appCtx as any,
        );
        const { nodes, imagesToRename } = denormalizeFigmaData(figmaData);
        const nodeImages = await uploadNodeImages(nodes, appCtx as any);

        const node = tplNodeFromFigmaData(
          {} as StudioCtx, // TODO: Figure out why fakeStudioCtx() breaks the test
          vtm,
          site,
          siteOps as any,
          nodes,
          uploadedImages,
          nodeImages,
          imagesToRename,
          false,
        );
        expect(!!node).toBeTruthy();

        const bundler = new Bundler();

        // Force the iids to start from 1
        (bundler as any).getNewIid = (() => {
          let nextIid = 1;
          return () => {
            const iid = nextIid;
            nextIid++;
            return `${iid}`;
          };
        })();

        const nodeBundle = bundler.bundle(node!, "", "");

        expect(nodeBundle).toMatchSnapshot();
      });
    });

    it("matches uniqueName outputs when deduplicating repeated layer names via uniqueNameFromSet", () => {
      const inputs = [
        "Vector",
        "Vector",
        "Vector 1",
        "Vector 1",
        "Vector",
        "Vector 2",
        "Frame",
        "Frame",
        "Frame 4",
        "Frame",
      ];
      const expectedSeen: string[] = [];
      const fastSeen = new Set<string>();
      const nextSuffixCache = new Map<string, number>();

      for (const raw of inputs) {
        const expected = common.uniqueName(expectedSeen, raw, {
          normalize: toVarName,
        });
        expectedSeen.push(expected);

        const actual = common.uniqueNameFromSet(fastSeen, raw, {
          normalize: toVarName,
          nextSuffixCache,
        });
        fastSeen.add(toVarName(actual));

        expect(actual).toBe(expected);
      }
    });
  });

  describe("insertFigmaPages", () => {
    it("creates one Page per Figma page and groups them into one MixedArena", async () => {
      const { studioCtx } = fakeStudioCtx();
      const mkFrameNode = (name: string, width: number, height: number) =>
        ({
          type: "FRAME",
          name,
          visible: true,
          opacity: 1,
          width,
          height,
          relativeTransform: [
            [1, 0, 0],
            [0, 1, 0],
          ],
          fills: [],
          strokes: [],
          effects: [],
          children: [],
          parent: null,
        }) as any;

      const pagesCountBefore = studioCtx.site.pageArenas.length;
      const arenasCountBefore = studioCtx.site.arenas.length;

      const imported = await insertFigmaPages(
        studioCtx,
        [
          {
            pageName: "REQ195_还款2.0设计稿",
            figmaData: {
              nodes: [mkFrameNode("ScreenA", 390, 844)],
              uploadedImages: new Map(),
              nodeImages: new Map(),
              imagesToRename: new Map(),
            },
          },
          {
            pageName: "回收站",
            figmaData: {
              nodes: [mkFrameNode("TrashCard", 800, 600)],
              uploadedImages: new Map(),
              nodeImages: new Map(),
              imagesToRename: new Map(),
            },
          },
        ],
        "202611-还款模块优化",
      );

      expect(imported).toEqual(["REQ195_还款2.0设计稿", "回收站"]);
      expect(studioCtx.site.pageArenas).toHaveLength(pagesCountBefore + 2);
      const createdPages = studioCtx.site.components.filter(
        (comp) =>
          isPageComponent(comp) &&
          (comp.name === "REQ195_还款2.0设计稿" || comp.name === "回收站"),
      );
      expect(createdPages).toHaveLength(2);
      expect(studioCtx.site.arenas).toHaveLength(arenasCountBefore + 1);
      const arena = studioCtx.currentArena;
      expect(isMixedArena(arena)).toBe(true);
      if (isMixedArena(arena)) {
        expect(arena.name).toBe("202611-还款模块优化");
        const frames = arena.children.map((child) =>
          ensureKnownArenaFrame(child),
        );
        expect(frames).toHaveLength(2);
        expect(frames.map((f) => f.container.component.name)).toEqual([
          "REQ195_还款2.0设计稿",
          "回收站",
        ]);
        expect(frames[0].width).toBe(390);
        expect(frames[0].height).toBe(844);
        expect(frames[1].width).toBe(800);
        expect(frames[1].height).toBe(600);
        expect(frames[1].left!).toBeGreaterThanOrEqual(
          frames[0].left! + frames[0].width,
        );
      }
    });

    it("converts rich-text styleRuns to StyleMarkers and keeps rotated ABSOLUTE auto-layout children unboxed", () => {
      const site = createSite();
      const tplMgr = createTplMgr(site);
      const vtm = createVariantTplMgr(site, tplMgr);
      const siteOps = createSiteOps(tplMgr);
      const container: any = {
        id: "1:1",
        type: "FRAME",
        name: "Row",
        visible: true,
        opacity: 1,
        blendMode: "PASS_THROUGH",
        width: 200,
        height: 40,
        layoutMode: "HORIZONTAL",
        layoutWrap: "NO_WRAP",
        primaryAxisSizingMode: "FIXED",
        counterAxisSizingMode: "FIXED",
        primaryAxisAlignItems: "MIN",
        counterAxisAlignItems: "CENTER",
        paddingLeft: 0,
        paddingRight: 0,
        paddingTop: 0,
        paddingBottom: 0,
        itemSpacing: 0,
        relativeTransform: [
          [1, 0, 0],
          [0, 1, 0],
        ],
        fills: [],
        strokes: [],
        effects: [],
        parent: null,
      };
      const rotatedAbsRect: any = {
        id: "1:2",
        type: "RECTANGLE",
        name: "RotatedBg",
        visible: true,
        opacity: 1,
        blendMode: "PASS_THROUGH",
        layoutPositioning: "ABSOLUTE",
        x: 0,
        y: 0,
        width: 40,
        height: 40,
        relativeTransform: [
          [0, -1, 0],
          [1, 0, 0],
        ],
        constraints: { horizontal: "MIN", vertical: "MIN" },
        fills: [],
        strokes: [],
        effects: [],
        parent: container,
      };
      const richText: any = {
        id: "1:3",
        type: "TEXT",
        name: "Price",
        visible: true,
        opacity: 1,
        blendMode: "PASS_THROUGH",
        layoutPositioning: "AUTO",
        x: 0,
        y: 0,
        width: 100,
        height: 20,
        relativeTransform: [
          [1, 0, 0],
          [0, 1, 0],
        ],
        constraints: { horizontal: "MIN", vertical: "MIN" },
        fills: [
          { type: "SOLID", visible: true, opacity: 1, color: { r: 0, g: 0, b: 0 } },
        ],
        strokes: [],
        effects: [],
        characters: "Total $8",
        fontSize: 14,
        fontName: { family: "Lato", style: "Regular" },
        textAlignHorizontal: "LEFT",
        textAlignVertical: "TOP",
        textAutoResize: "WIDTH_AND_HEIGHT",
        styleRuns: [
          {
            start: 6,
            length: 2,
            style: {
              fontSize: 18,
              fontName: { family: "Lato", style: "Bold" },
            },
          },
        ],
        parent: container,
      };
      container.children = [rotatedAbsRect, richText];

      const root = tplNodeFromFigmaData(
        {} as StudioCtx,
        vtm,
        site,
        siteOps as any,
        [container],
        new Map(),
        new Map(),
        new Map(),
        false,
      );
      expect(isKnownTplTag(root)).toBe(true);
      if (isKnownTplTag(root)) {
        const bgTag = root.children[0];
        const textTag = root.children[1];
        expect(isKnownTplTag(bgTag) && bgTag.name).toBe("RotatedBg");
        expect(isKnownTplTag(bgTag) && bgTag.vsettings[0].rs.values.position).toBe(
          "absolute",
        );
        if (isKnownTplTag(textTag) && isKnownRawText(textTag.vsettings[0].text)) {
          const markers = textTag.vsettings[0].text.markers;
          expect(markers).toHaveLength(1);
          expect(isKnownStyleMarker(markers[0])).toBe(true);
          if (isKnownStyleMarker(markers[0])) {
            expect(markers[0].position).toBe(6);
            expect(markers[0].length).toBe(2);
            expect(markers[0].rs.values).toMatchObject({
              "font-size": "18px",
              "font-weight": "700",
            });
          }
        }
      }
    });

    it("eliminates Chromium subpixel seam between abutting solid-edge sections", () => {
      const site = createSite();
      const tplMgr = createTplMgr(site);
      const vtm = createVariantTplMgr(site, tplMgr);
      const siteOps = createSiteOps(tplMgr);
      const cream = {
        type: "SOLID",
        visible: true,
        opacity: 1,
        color: { r: 1, g: 251 / 255, b: 240 / 255 },
      };
      const green = {
        type: "SOLID",
        visible: true,
        opacity: 1,
        color: { r: 47 / 255, g: 97 / 255, b: 82 / 255 },
      };

      const screen: any = {
        type: "FRAME",
        name: "Screen",
        visible: true,
        opacity: 1,
        width: 375,
        height: 812,
        x: 0,
        y: 0,
        relativeTransform: [
          [1, 0, 0],
          [0, 1, 0],
        ],
        layoutMode: "NONE",
        fills: [cream],
        strokes: [],
        effects: [],
        children: [],
        parent: null,
      };
      const topBar: any = {
        type: "FRAME",
        name: "TopBar",
        visible: true,
        opacity: 1,
        width: 375,
        height: 88,
        x: 0,
        y: 0,
        relativeTransform: [
          [1, 0, 0],
          [0, 1, 0],
        ],
        constraints: { horizontal: "MIN", vertical: "MIN" },
        layoutMode: "NONE",
        fills: [green],
        strokes: [],
        effects: [],
        children: [],
        parent: screen,
      };
      const contentBg: any = {
        type: "RECTANGLE",
        name: "Background",
        visible: true,
        opacity: 1,
        width: 375,
        height: 105,
        x: 0,
        y: 0,
        relativeTransform: [
          [1, 0, 0],
          [0, 1, 0],
        ],
        constraints: { horizontal: "MIN", vertical: "MIN" },
        fills: [green],
        strokes: [],
        effects: [],
      };
      const content: any = {
        type: "FRAME",
        name: "Content",
        visible: true,
        opacity: 1,
        width: 375,
        height: 556,
        x: 0,
        y: 88,
        relativeTransform: [
          [1, 0, 0],
          [0, 1, 88],
        ],
        constraints: { horizontal: "MIN", vertical: "MIN" },
        layoutMode: "NONE",
        clipsContent: true,
        fills: [cream],
        strokes: [],
        effects: [],
        children: [contentBg],
        parent: screen,
      };
      contentBg.parent = content;
      screen.children = [topBar, content];

      const root = tplNodeFromFigmaData(
        {} as StudioCtx,
        vtm,
        site,
        siteOps as any,
        [screen],
        new Map(),
        new Map(),
        new Map(),
        false,
      );
      expect(isKnownTplTag(root)).toBe(true);
      if (isKnownTplTag(root)) {
        const topBarTag = root.children[0];
        const contentTag = root.children[1];
        expect(isKnownTplTag(topBarTag)).toBe(true);
        expect(isKnownTplTag(contentTag)).toBe(true);
        if (isKnownTplTag(topBarTag) && isKnownTplTag(contentTag)) {
          expect(topBarTag.vsettings[0].rs.values["box-shadow"]).toBe(
            "0px 1px 0px 0px rgba(47, 97, 82, 1)",
          );
          expect(contentTag.vsettings[0].rs.values.background).toBeUndefined();
        }
      }
    });

    it("applies compensating margins for expanded SVG viewBoxes and preserves italic fontStyle", async () => {
      const site = createSite();
      const tplMgr = createTplMgr(site);
      const vtm = createVariantTplMgr(site, tplMgr);
      const siteOps = createSiteOps(tplMgr);
      const { appCtx } = fakeAppCtx();
      vi.spyOn(domUtils, "maybeUploadImage").mockImplementation(
        async (_, img, type: any, file) => ({
          imageResult: img,
          opts: {
            type,
            name: file instanceof File ? file.name : file,
          },
        }),
      );

      const svgXml =
        '<svg xmlns="http://www.w3.org/2000/svg" width="53" height="53" viewBox="-1.5 -1.5 53 53"><ellipse cx="25" cy="25" rx="25" ry="25" fill="none" stroke="rgba(255,214,0,1)" stroke-width="3"/></svg>';
      const ellipse: any = {
        id: "1:10",
        type: "ELLIPSE",
        name: "StepCircle",
        visible: true,
        opacity: 1,
        blendMode: "PASS_THROUGH",
        layoutPositioning: "AUTO",
        x: 10,
        y: 20,
        width: 50,
        height: 50,
        relativeTransform: [
          [1, 0, 10],
          [0, 1, 20],
        ],
        constraints: { horizontal: "MIN", vertical: "MIN" },
        fills: [],
        strokes: [
          {
            type: "SOLID",
            visible: true,
            opacity: 1,
            color: { r: 1, g: 0.84, b: 0 },
          },
        ],
        strokeWeight: 3,
        strokeAlign: "CENTER",
        effects: [],
        svgData: svgXml,
        parent: null,
      };
      const stepLabel: any = {
        id: "1:11",
        type: "TEXT",
        name: "01",
        visible: true,
        opacity: 1,
        blendMode: "PASS_THROUGH",
        layoutPositioning: "AUTO",
        x: 10,
        y: 80,
        width: 24,
        height: 20,
        relativeTransform: [
          [1, 0, 10],
          [0, 1, 80],
        ],
        constraints: { horizontal: "MIN", vertical: "MIN" },
        fills: [
          { type: "SOLID", visible: true, opacity: 1, color: { r: 0, g: 0, b: 0 } },
        ],
        strokes: [],
        effects: [],
        characters: "01",
        fontSize: 16,
        fontName: { family: "Inter", style: "Bold Italic" },
        textAlignHorizontal: "CENTER",
        textAlignVertical: "TOP",
        textAutoResize: "WIDTH_AND_HEIGHT",
        parent: null,
      };
      const container: any = {
        id: "1:9",
        type: "FRAME",
        name: "Step",
        visible: true,
        opacity: 1,
        blendMode: "PASS_THROUGH",
        width: 100,
        height: 120,
        layoutMode: "NONE",
        relativeTransform: [
          [1, 0, 0],
          [0, 1, 0],
        ],
        fills: [],
        strokes: [],
        effects: [],
        children: [ellipse, stepLabel],
        parent: null,
      };
      ellipse.parent = container;
      stepLabel.parent = container;

      const nodeImages = await uploadNodeImages([container], appCtx as any);
      const root = tplNodeFromFigmaData(
        {} as StudioCtx,
        vtm,
        site,
        siteOps as any,
        [container],
        new Map(),
        nodeImages,
        new Map(),
        false,
      );
      expect(isKnownTplTag(root)).toBe(true);
      if (isKnownTplTag(root)) {
        const circleTag = root.children[0];
        const labelTag = root.children[1];
        expect(isKnownTplTag(circleTag)).toBe(true);
        expect(isKnownTplTag(labelTag)).toBe(true);
        if (isKnownTplTag(circleTag) && isKnownTplTag(labelTag)) {
          expect(circleTag.vsettings[0].rs.values).toMatchObject({
            width: "53px",
            height: "53px",
            "max-width": "none",
            "margin-left": "-1.5px",
            "margin-top": "-1.5px",
            "margin-right": "-1.5px",
            "margin-bottom": "-1.5px",
          });
          expect(labelTag.vsettings[0].rs.values).toMatchObject({
            "font-weight": "700",
            "font-style": "italic",
          });
        }
      }
    });

    it("propagates hidden state to transformed auto-layout wrapper boxes and emits minWidth", () => {
      const site = createSite();
      const tplMgr = createTplMgr(site);
      const vtm = createVariantTplMgr(site, tplMgr);
      const siteOps = createSiteOps(tplMgr);
      const hiddenRotated: any = {
        id: "2:1",
        type: "FRAME",
        name: "ExpandArrow",
        visible: false,
        opacity: 1,
        blendMode: "PASS_THROUGH",
        layoutPositioning: "AUTO",
        layoutAlign: "INHERIT",
        layoutGrow: 0,
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        layoutMode: "NONE",
        x: 12,
        y: 0,
        width: 12,
        height: 12,
        relativeTransform: [
          [0, -1, 12],
          [1, 0, 0],
        ],
        constraints: { horizontal: "MIN", vertical: "MIN" },
        fills: [],
        strokes: [],
        effects: [],
        children: [],
        parent: null,
      };
      const amountCol: any = {
        id: "2:2",
        type: "FRAME",
        name: "AmountCol",
        visible: true,
        opacity: 1,
        blendMode: "PASS_THROUGH",
        layoutPositioning: "AUTO",
        layoutAlign: "INHERIT",
        layoutGrow: 0,
        layoutSizingHorizontal: "HUG",
        layoutSizingVertical: "HUG",
        layoutMode: "VERTICAL",
        primaryAxisSizingMode: "AUTO",
        counterAxisSizingMode: "AUTO",
        primaryAxisAlignItems: "MIN",
        counterAxisAlignItems: "MIN",
        itemSpacing: 4,
        paddingLeft: 0,
        paddingRight: 0,
        paddingTop: 0,
        paddingBottom: 0,
        x: 0,
        y: 0,
        width: 112,
        height: 46,
        minWidth: 112,
        relativeTransform: [
          [1, 0, 0],
          [0, 1, 0],
        ],
        constraints: { horizontal: "MIN", vertical: "MIN" },
        fills: [],
        strokes: [],
        effects: [],
        children: [],
        parent: null,
      };
      const row: any = {
        id: "2:0",
        type: "FRAME",
        name: "Row",
        visible: true,
        opacity: 1,
        blendMode: "PASS_THROUGH",
        layoutMode: "HORIZONTAL",
        primaryAxisSizingMode: "FIXED",
        counterAxisSizingMode: "AUTO",
        primaryAxisAlignItems: "SPACE_BETWEEN",
        counterAxisAlignItems: "MIN",
        itemSpacing: 10,
        paddingLeft: 0,
        paddingRight: 0,
        paddingTop: 0,
        paddingBottom: 0,
        width: 295,
        height: 46,
        relativeTransform: [
          [1, 0, 0],
          [0, 1, 0],
        ],
        fills: [],
        strokes: [],
        effects: [],
        children: [amountCol, hiddenRotated],
        parent: null,
      };
      amountCol.parent = row;
      hiddenRotated.parent = row;

      const root = tplNodeFromFigmaData(
        {} as StudioCtx,
        vtm,
        site,
        siteOps as any,
        [row],
        new Map(),
        new Map(),
        new Map(),
        false,
      );
      expect(isKnownTplTag(root)).toBe(true);
      if (isKnownTplTag(root)) {
        const colTag = root.children[0];
        const wrapperTag = root.children[1];
        expect(isKnownTplTag(colTag)).toBe(true);
        expect(isKnownTplTag(wrapperTag)).toBe(true);
        if (isKnownTplTag(colTag) && isKnownTplTag(wrapperTag)) {
          expect(colTag.vsettings[0].rs.values).toMatchObject({
            "min-width": "112px",
          });
          expect(wrapperTag.vsettings[0].dataCond).toBeDefined();
        }
      }
    });
  });
});
