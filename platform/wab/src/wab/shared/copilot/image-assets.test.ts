import {
  buildImageAssetSummary,
  normalizeAssetUuid,
  readImageAssetSourcesFromSite,
} from "@/wab/shared/copilot/image-assets";
import { ComponentType } from "@/wab/shared/core/components";
import { ImageAssetType } from "@/wab/shared/core/image-asset-type";
import { mkImageAsset, mkImageAssetRef } from "@/wab/shared/core/image-assets";
import { createSite } from "@/wab/shared/core/sites";
import { mkTplTagX } from "@/wab/shared/core/tpls";
import { isKnownTplTag } from "@/wab/shared/model/classes";
import { ensureVariantSetting } from "@/wab/shared/Variants";
import { TplMgr } from "@/wab/shared/TplMgr";

describe("copilot image-assets helpers", () => {
  it("normalizes cssVar and var(--image-...) forms", () => {
    expect(normalizeAssetUuid("abc123")).toBe("abc123");
    expect(normalizeAssetUuid("--image-abc123")).toBe("abc123");
    expect(normalizeAssetUuid("var(--image-abc123)")).toBe("abc123");
  });

  it("extracts background and mask references and filters sources", () => {
    const site = createSite();
    const tplMgr = new TplMgr({ site });

    const pic = mkImageAsset({
      name: "Delete 3D Icon",
      type: ImageAssetType.Picture,
      dataUri: "data:image/png;base64,AAAA",
      width: 352,
      height: 352,
      aspectRatio: 1,
    });
    const mask = mkImageAsset({
      name: "Mask Shape",
      type: ImageAssetType.Icon,
      dataUri: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      width: 24,
      height: 24,
      aspectRatio: 1,
    });
    site.imageAssets.push(pic, mask);

    const bgNode = mkTplTagX("div", { name: "PopupIcon" });
    const maskNode = mkTplTagX("div", { name: "MaskedBox" });
    const page = tplMgr.addComponent({
      name: "AccountPage",
      type: ComponentType.Page,
    });
    if (!isKnownTplTag(page.tplTree)) {
      throw new Error("Expected page root to be a TplTag");
    }
    page.tplTree.children.push(bgNode, maskNode);
    const bgVs = ensureVariantSetting(bgNode, [page.variants[0]]);
    bgVs.rs.values["background"] = `${mkImageAssetRef(pic)} center center / contain no-repeat`;
    const maskVs = ensureVariantSetting(maskNode, [page.variants[0]]);
    maskVs.rs.values["-webkit-mask-image"] = mkImageAssetRef(mask);

    const picSummary = buildImageAssetSummary(site, pic);
    expect(picSummary.cssVar).toBe(`--image-${pic.uuid}`);
    expect(picSummary.mimeType).toBe("image/png");
    expect(picSummary.usedBy).toEqual([
      expect.objectContaining({
        usageType: "background",
        componentUuid: page.uuid,
        elementUuid: bgNode.uuid,
      }),
    ]);

    const maskSummary = buildImageAssetSummary(site, mask);
    expect(maskSummary.mimeType).toBe("image/svg+xml");
    expect(maskSummary.usedBy).toEqual([
      expect.objectContaining({
        usageType: "mask",
        componentUuid: page.uuid,
        elementUuid: maskNode.uuid,
      }),
    ]);

    expect(
      readImageAssetSourcesFromSite(site, { cssVars: [`var(--image-${pic.uuid})`] }),
    ).toEqual([expect.objectContaining({ uuid: pic.uuid, dataUri: pic.dataUri })]);

    expect(
      readImageAssetSourcesFromSite(site, { componentUuid: page.uuid, type: "icon" }),
    ).toEqual([expect.objectContaining({ uuid: mask.uuid })]);

    expect(readImageAssetSourcesFromSite(site, { all: true })).toHaveLength(2);
  });
});
