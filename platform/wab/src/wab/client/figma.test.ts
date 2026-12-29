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
import { FrameViewMode, getArenaFrames, isMixedArena } from "@/wab/shared/Arenas";
import { isPageComponent } from "@/wab/shared/core/components";
import { ensureKnownArenaFrame, ensureKnownTplTag, isKnownRawText, isKnownStyleMarker, isKnownTplTag } from "@/wab/shared/model/classes";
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

    it("creates one MixedArena per Figma page, one Page per top-level layer, preserves relative positions, and uses a single-column PageArena", async () => {
      const { studioCtx } = fakeStudioCtx();
      const pagesCountBefore = studioCtx.site.pageArenas.length;
      const arenasCountBefore = studioCtx.site.arenas.length;

      const imported = await insertFigmaPages(studioCtx, [
        {
          arenaName: "REQ195_还款2.0设计稿",
          layers: [
            {
              pageName: "还款H5引导页",
              x: 100,
              y: 200,
              width: 390,
              height: 844,
              figmaData: {
                nodes: [mkFrameNode("还款H5引导页", 390, 844)],
                uploadedImages: new Map(),
                nodeImages: new Map(),
                imagesToRename: new Map(),
              },
            },
            {
              pageName: "首页优化",
              x: 560,
              y: 320,
              width: 390,
              height: 900,
              figmaData: {
                nodes: [mkFrameNode("首页优化", 390, 900)],
                uploadedImages: new Map(),
                nodeImages: new Map(),
                imagesToRename: new Map(),
              },
            },
          ],
        },
        {
          arenaName: "回收站",
          layers: [
            {
              pageName: "TrashCard",
              x: 0,
              y: 0,
              width: 800,
              height: 600,
              figmaData: {
                nodes: [mkFrameNode("TrashCard", 800, 600)],
                uploadedImages: new Map(),
                nodeImages: new Map(),
                imagesToRename: new Map(),
              },
            },
          ],
        },
      ]);

      expect(imported).toEqual(["还款H5引导页", "首页优化", "TrashCard"]);
      expect(studioCtx.site.pageArenas).toHaveLength(pagesCountBefore + 3);
      const expectedSizes = new Map([
        ["还款H5引导页", { width: 390, height: 844 }],
        ["首页优化", { width: 390, height: 900 }],
        ["TrashCard", { width: 800, height: 600 }],
      ]);
      for (const pageArena of studioCtx.site.pageArenas) {
        const expected = expectedSizes.get(pageArena.component.name);
        if (!expected) {
          continue;
        }
        expect(pageArena.matrix.rows[0].cols).toHaveLength(1);
        expect(pageArena.matrix.rows[0].cols[0].frame.width).toBe(
          expected.width,
        );
        expect(pageArena.matrix.rows[0].cols[0].frame.height).toBe(
          expected.height,
        );
      }

      const createdPages = studioCtx.site.components.filter(
        (comp) =>
          isPageComponent(comp) &&
          ["还款H5引导页", "首页优化", "TrashCard"].includes(comp.name),
      );
      expect(createdPages).toHaveLength(3);
      expect(studioCtx.site.arenas).toHaveLength(arenasCountBefore + 2);

      const firstArena = studioCtx.currentArena;
      expect(isMixedArena(firstArena)).toBe(true);
      if (isMixedArena(firstArena)) {
        expect(firstArena.name).toBe("REQ195_还款2.0设计稿");
        const frames = firstArena.children.map((child) =>
          ensureKnownArenaFrame(child),
        );
        expect(frames).toHaveLength(2);
        expect(frames.map((f) => f.container.component.name)).toEqual([
          "还款H5引导页",
          "首页优化",
        ]);
        expect(frames[0].width).toBe(390);
        expect(frames[0].height).toBe(844);
        expect(frames[1].width).toBe(390);
        expect(frames[1].height).toBe(900);
        expect(frames[1].left! - frames[0].left!).toBe(460);
        expect(frames[1].top! - frames[0].top!).toBe(120);
      }

      const secondArena = studioCtx.site.arenas.find(
        (a) => a.name === "回收站",
      );
      expect(isMixedArena(secondArena)).toBe(true);
      if (isMixedArena(secondArena)) {
        const frames = secondArena.children.map((child) =>
          ensureKnownArenaFrame(child),
        );
        expect(frames).toHaveLength(1);
        expect(frames[0].container.component.name).toBe("TrashCard");
        expect(frames[0].width).toBe(800);
        expect(frames[0].height).toBe(600);
      }
    });

    it("initializes a desktop-only single-column PageArena when importing a desktop Figma page into an empty project", async () => {
      const { studioCtx } = fakeStudioCtx();
      expect(studioCtx.site.pageArenas).toHaveLength(0);

      await insertFigmaPages(studioCtx, [
        {
          arenaName: "Web",
          layers: [
            {
              pageName: "Dashboard",
              x: 0,
              y: 0,
              width: 1440,
              height: 900,
              figmaData: {
                nodes: [mkFrameNode("Dashboard", 1440, 900)],
                uploadedImages: new Map(),
                nodeImages: new Map(),
                imagesToRename: new Map(),
              },
            },
          ],
        },
      ]);

      expect(studioCtx.site.pageArenas).toHaveLength(1);
      const cols = studioCtx.site.pageArenas[0].matrix.rows[0].cols;
      expect(cols).toHaveLength(1);
      expect(cols[0].frame.width).toBe(1440);
      expect(cols[0].frame.height).toBe(900);

      // Importing another page into an existing single-column project should
      // use the new page's own dimensions rather than the first page's size.
      await insertFigmaPages(studioCtx, [
        {
          arenaName: "Assets",
          layers: [
            {
              pageName: "BrandAssets",
              x: 0,
              y: 0,
              width: 800,
              height: 600,
              figmaData: {
                nodes: [mkFrameNode("BrandAssets", 800, 600)],
                uploadedImages: new Map(),
                nodeImages: new Map(),
                imagesToRename: new Map(),
              },
            },
          ],
        },
      ]);
      expect(studioCtx.site.pageArenas).toHaveLength(2);
      const secondPageCols = studioCtx.site.pageArenas[1].matrix.rows[0].cols;
      expect(secondPageCols).toHaveLength(1);
      expect(secondPageCols[0].frame.width).toBe(800);
      expect(secondPageCols[0].frame.height).toBe(600);
    });

    it("keeps direct children of a stretch Page root in pixel vertical coordinates instead of collapsing percentage heights", async () => {
      const { studioCtx } = fakeStudioCtx();
      const rootNode: any = {
        id: "section",
        type: "FRAME",
        name: "优化后总览",
        visible: true,
        opacity: 1,
        width: 5425,
        height: 3099,
        layoutMode: "NONE",
        relativeTransform: [
          [1, 0, 0],
          [0, 1, 0],
        ],
        fills: [],
        strokes: [],
        effects: [],
        children: [],
        parent: null,
      };
      rootNode.children = [
        {
          id: "screen",
          type: "FRAME",
          name: "P1-借款记录",
          visible: true,
          opacity: 1,
          x: 762,
          y: 236,
          width: 375,
          height: 1482,
          layoutMode: "NONE",
          relativeTransform: [
            [1, 0, 762],
            [0, 1, 236],
          ],
          constraints: { horizontal: "SCALE", vertical: "SCALE" },
          fills: [],
          strokes: [],
          effects: [],
          children: [],
          parent: rootNode,
        },
        {
          id: "footer",
          type: "FRAME",
          name: "BottomBar",
          visible: true,
          opacity: 1,
          x: 0,
          y: 2999,
          width: 5425,
          height: 100,
          layoutMode: "NONE",
          relativeTransform: [
            [1, 0, 0],
            [0, 1, 2999],
          ],
          constraints: { horizontal: "MIN", vertical: "MAX" },
          fills: [],
          strokes: [],
          effects: [],
          children: [],
          parent: rootNode,
        },
      ];

      await insertFigmaPages(studioCtx, [
        {
          arenaName: "REQ195",
          layers: [
            {
              pageName: "优化后总览",
              x: 0,
              y: 0,
              width: 5425,
              height: 3099,
              figmaData: {
                nodes: [rootNode],
                uploadedImages: new Map(),
                nodeImages: new Map(),
                imagesToRename: new Map(),
              },
            },
          ],
        },
      ]);

      const page = studioCtx.site.components.find(
        (comp) => isPageComponent(comp) && comp.name === "优化后总览",
      )!;
      const rootTag = ensureKnownTplTag(page.tplTree);
      expect(rootTag.vsettings[0].rs.values).toMatchObject({
        width: "stretch",
        height: "stretch",
        display: "block",
      });
      const boardTag = ensureKnownTplTag(rootTag.children[0]);
      expect(boardTag.vsettings[0].rs.values).toMatchObject({
        position: "relative",
        width: "5425px",
        height: "3099px",
      });
      const screenTag = ensureKnownTplTag(boardTag.children[0]);
      const footerTag = ensureKnownTplTag(boardTag.children[1]);
      expect(screenTag.vsettings[0].rs.values).toMatchObject({
        top: "236px",
        height: "1482px",
      });
      expect(footerTag.vsettings[0].rs.values).toMatchObject({
        top: "2999px",
        height: "100px",
      });
      expect(footerTag.vsettings[0].rs.values.bottom).toBeUndefined();
      const mixedFrame = getArenaFrames(
        studioCtx.site.arenas.find((a) => a.name === "REQ195")!,
      )[0];
      expect(mixedFrame.viewMode).toBe(FrameViewMode.Stretch);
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

    it("maps overflowDirection to scroll CSS and prevents non-growing auto-layout children from shrinking", () => {
      const site = createSite();
      const tplMgr = createTplMgr(site);
      const vtm = createVariantTplMgr(site, tplMgr);
      const siteOps = createSiteOps(tplMgr);
      const hugSection: any = {
        id: "3:2",
        type: "FRAME",
        name: "BodySection",
        visible: true,
        opacity: 1,
        blendMode: "PASS_THROUGH",
        clipsContent: true,
        layoutPositioning: "AUTO",
        layoutAlign: "STRETCH",
        layoutGrow: 0,
        layoutSizingHorizontal: "FILL",
        layoutSizingVertical: "HUG",
        layoutMode: "VERTICAL",
        primaryAxisSizingMode: "AUTO",
        counterAxisSizingMode: "FIXED",
        primaryAxisAlignItems: "MIN",
        counterAxisAlignItems: "MIN",
        itemSpacing: 24,
        paddingLeft: 0,
        paddingRight: 0,
        paddingTop: 0,
        paddingBottom: 0,
        width: 335,
        height: 566,
        relativeTransform: [
          [1, 0, 20],
          [0, 1, 20],
        ],
        fills: [],
        strokes: [],
        effects: [],
        children: [],
        parent: null,
      };
      const growingChild: any = {
        ...hugSection,
        id: "3:3",
        name: "GrowingChild",
        layoutGrow: 1,
      };
      const scrollFrame: any = {
        id: "3:1",
        type: "FRAME",
        name: "ScrollContainer",
        visible: true,
        opacity: 1,
        blendMode: "PASS_THROUGH",
        clipsContent: true,
        overflowDirection: "VERTICAL",
        layoutPositioning: "AUTO",
        layoutAlign: "INHERIT",
        layoutGrow: 0,
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        layoutMode: "VERTICAL",
        primaryAxisSizingMode: "FIXED",
        counterAxisSizingMode: "FIXED",
        primaryAxisAlignItems: "MIN",
        counterAxisAlignItems: "MIN",
        itemSpacing: 16,
        paddingLeft: 20,
        paddingRight: 20,
        paddingTop: 20,
        paddingBottom: 24,
        width: 375,
        height: 554,
        relativeTransform: [
          [1, 0, 0],
          [0, 1, 88],
        ],
        fills: [],
        strokes: [],
        effects: [],
        children: [hugSection, growingChild],
        parent: null,
      };
      hugSection.parent = scrollFrame;
      growingChild.parent = scrollFrame;

      const root = tplNodeFromFigmaData(
        {} as StudioCtx,
        vtm,
        site,
        siteOps as any,
        [scrollFrame],
        new Map(),
        new Map(),
        new Map(),
        false,
      );
      expect(isKnownTplTag(root)).toBe(true);
      if (isKnownTplTag(root)) {
        expect(root.vsettings[0].rs.values).toMatchObject({
          "overflow-x": "hidden",
          "overflow-y": "auto",
        });
        expect(root.vsettings[0].rs.values.overflow).toBeUndefined();
        const sectionTag = root.children[0];
        const growTag = root.children[1];
        expect(isKnownTplTag(sectionTag)).toBe(true);
        expect(isKnownTplTag(growTag)).toBe(true);
        if (isKnownTplTag(sectionTag) && isKnownTplTag(growTag)) {
          expect(sectionTag.vsettings[0].rs.values["flex-shrink"]).toBe("0");
          expect(growTag.vsettings[0].rs.values["flex-shrink"]).toBeUndefined();
        }
      }
    });
  });
});
