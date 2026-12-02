import { AppCtx } from "@/wab/client/app-ctx";
import * as siteOps from "@/wab/client/components/canvas/site-ops";
import * as domUtils from "@/wab/client/dom-utils";
import { ResizableImage } from "@/wab/client/dom-utils";
import {
  createFigmaUploadCache,
  uploadFigmaImages,
  uploadNodeImages,
} from "@/wab/client/figma-importer/assets";
import * as localSvgo from "@/wab/client/figma-importer/local-svgo";
import { FrameNode, SceneNode } from "@/wab/client/figma-importer/plugin-types";
import { FigmaData } from "@/wab/client/figma-importer/types";
import { ImageAssetType } from "@/wab/shared/core/image-asset-type";

function vectorNode(name: string, svgData: string, width = 16): SceneNode {
  return {
    type: "VECTOR",
    name,
    width,
    height: width,
    svgData,
  } as unknown as SceneNode;
}

describe("figma-importer assets", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("processes valid SVGs locally without calling /api/v1/process-svg", async () => {
    const svgA = '<svg viewBox="0 0 16 16"><path d="M0 0h16v16H0z"/></svg>';
    const processSvg = vi.fn();
    const uploadSvgSpy = vi
      .spyOn(siteOps, "uploadSvgImage")
      .mockImplementation(
        async (xml, _isVector, width, height, appCtx, name) => {
          const processed = await appCtx.api.processSvg({ svgXml: xml });
          return {
            imageResult: new ResizableImage(
              `data:image/svg,${processed.status === "success" ? processed.result.xml : xml}`,
              width,
              height,
              undefined,
            ),
            opts: {
              type: ImageAssetType.Icon,
              name,
            },
          };
        },
      );

    const appCtx = { api: { processSvg } } as unknown as AppCtx;
    const node = vectorNode("LocalIcon", svgA);
    const result = await uploadNodeImages([node], appCtx, createFigmaUploadCache());

    expect(processSvg).not.toHaveBeenCalled();
    expect(uploadSvgSpy).toHaveBeenCalledOnce();
    expect(result.get(node)?.imageResult.url).toContain("<svg");
  });

  it("deduplicates repeated SVGs across pages and runs fallback uploads concurrently", async () => {
    vi.spyOn(localSvgo, "processSvgLocally").mockReturnValue(undefined);
    const svgA = '<svg viewBox="0 0 16 16"><path d="M0 0h16v16H0z"/></svg>';
    const svgB = '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="4"/></svg>';

    let inFlight = 0;
    let maxInFlight = 0;
    const processSvgCalls: string[] = [];
    const uploadSvgSpy = vi
      .spyOn(siteOps, "uploadSvgImage")
      .mockImplementation(
        async (xml, _isVector, width, height, appCtx, name) => {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            await appCtx.api.processSvg({ svgXml: xml });
            await new Promise((resolve) => setTimeout(resolve, 10));
            return {
              imageResult: new ResizableImage(
                `data:image/svg,${xml}`,
                width,
                height,
                undefined,
              ),
              opts: {
                type: ImageAssetType.Icon,
                name,
              },
            };
          } finally {
            inFlight--;
          }
        },
      );

    const appCtx = {
      api: {
        processSvg: vi.fn(async ({ svgXml }: { svgXml: string }) => {
          processSvgCalls.push(svgXml);
          return { result: { status: "success", xml: svgXml } };
        }),
      },
    } as unknown as AppCtx;

    // 10 distinct SVGs + duplicates ensure multiple concurrent uploads run together.
    const nodes: FrameNode[] = [
      {
        type: "FRAME",
        name: "Page1",
        width: 100,
        height: 100,
        children: [
          vectorNode("Icon", svgA),
          vectorNode("Icon", svgA),
          vectorNode("IconDifferentName", svgA),
          ...Array.from({ length: 10 }, (_, idx) =>
            vectorNode(`Badge${idx}`, `${svgB}<!--${idx}-->`),
          ),
        ],
      } as unknown as FrameNode,
    ];

    const cache = createFigmaUploadCache();
    const firstPage = await uploadNodeImages(nodes, appCtx, cache);
    const secondPageNode = vectorNode("Icon", svgA);
    const secondPage = await uploadNodeImages([secondPageNode], appCtx, cache);

    expect(firstPage.size).toBe(13);
    expect(secondPage.size).toBe(1);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(8);
    // `Icon` on Page1, `IconDifferentName` on Page1, `Icon` on Page2 share 1 svgA processSvg call!
    expect(processSvgCalls.filter((xml) => xml === svgA)).toHaveLength(1);
    // Exact duplicate (`Icon` + svgA + size 16) across Page1 and Page2 shares 1 uploadSvgImage call!
    expect(uploadSvgSpy).toHaveBeenCalledTimes(12);
    expect(secondPage.get(secondPageNode)?.opts).toEqual({
      type: ImageAssetType.Icon,
      name: "Icon",
    });
  });

  it("caches uploaded raster image hashes across pages", async () => {
    const parseSpy = vi
      .spyOn(domUtils, "parseImage")
      .mockResolvedValue(
        new ResizableImage("data:image/png;base64,abc", 10, 10, undefined),
      );
    const uploadSpy = vi
      .spyOn(domUtils, "maybeUploadImage")
      .mockResolvedValue({
        imageResult: new ResizableImage(
          "https://cdn.example/img.png",
          10,
          10,
          undefined,
        ),
        opts: { type: ImageAssetType.Picture, name: "(unnamed)" },
      });

    const appCtx = { api: {} } as unknown as AppCtx;
    const figmaData = { i: { hash1: "AQID" } } as unknown as FigmaData;
    const cache = createFigmaUploadCache();

    const first = await uploadFigmaImages(figmaData, appCtx, cache);
    const second = await uploadFigmaImages(figmaData, appCtx, cache);

    expect(parseSpy).toHaveBeenCalledOnce();
    expect(uploadSpy).toHaveBeenCalledOnce();
    expect(first.get("hash1")?.imageResult.url).toBe(
      "https://cdn.example/img.png",
    );
    expect(second.get("hash1")?.opts).not.toBe(first.get("hash1")?.opts);
  });
});
