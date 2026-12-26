import {
  extractImageAssetUsages,
  mkImageAssetRef,
} from "@/wab/shared/core/image-assets";
import { findVariantSettingsUnderTpl } from "@/wab/shared/core/tpls";
import {
  Component,
  ImageAsset,
  Site,
  TplNode,
  isKnownTplComponent,
  isKnownTplTag,
} from "@/wab/shared/model/classes";

function getTplName(tpl: TplNode): string | undefined {
  return isKnownTplTag(tpl) || isKnownTplComponent(tpl)
    ? tpl.name ?? undefined
    : undefined;
}

export interface ImageAssetUsageEntry {
  usageType:
    | "tpl-image"
    | "background"
    | "mask"
    | "component-arg"
    | "component-param"
    | "mixin"
    | "page-meta";
  componentUuid?: string;
  componentName?: string;
  elementUuid?: string;
  elementName?: string;
  mixinUuid?: string;
  mixinName?: string;
}

export interface ImageAssetSummary {
  __type: "ImageAsset";
  uuid: string;
  cssVar: string;
  name: string;
  type: "picture" | "icon";
  width: number | null;
  height: number | null;
  aspectRatio: number | null;
  mimeType: string | null;
  usedBy: ImageAssetUsageEntry[];
}

export interface ImageAssetSource extends ImageAssetSummary {
  dataUri: string | null;
}

export function inferImageMimeType(dataUri: string | null | undefined): string | null {
  if (!dataUri) {
    return null;
  }
  const dataMatch = dataUri.match(/^data:([^;,]+)/i);
  if (dataMatch) {
    return dataMatch[1].toLowerCase();
  }
  const lower = dataUri.split(/[?#]/)[0].toLowerCase();
  if (lower.endsWith(".svg")) {
    return "image/svg+xml";
  }
  if (lower.endsWith(".png")) {
    return "image/png";
  }
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
    return "image/jpeg";
  }
  if (lower.endsWith(".webp")) {
    return "image/webp";
  }
  if (lower.endsWith(".gif")) {
    return "image/gif";
  }
  if (lower.endsWith(".avif")) {
    return "image/avif";
  }
  return null;
}

function collectExtraCssUsages(
  site: Site,
  asset: ImageAsset,
  existing: Set<string>,
): ImageAssetUsageEntry[] {
  const entries: ImageAssetUsageEntry[] = [];
  const cssRef = mkImageAssetRef(asset);
  const add = (entry: ImageAssetUsageEntry) => {
    const key = `${entry.usageType}|${entry.componentUuid ?? ""}|${entry.elementUuid ?? ""}|${entry.mixinUuid ?? ""}`;
    if (existing.has(key)) {
      return;
    }
    existing.add(key);
    entries.push(entry);
  };
  const scanTpl = (component: Component, root: TplNode) => {
    for (const [vs, tpl] of findVariantSettingsUnderTpl(root)) {
      const values = vs.rs.values;
      for (const [prop, usageType] of [
        ["background", "background"],
        ["background-image", "background"],
        ["backgroundImage", "background"],
        ["-webkit-mask-image", "mask"],
        ["mask-image", "mask"],
        ["maskImage", "mask"],
      ] as const) {
        const val = values[prop];
        if (val && val.includes(cssRef)) {
          add({
            usageType,
            componentUuid: component.uuid,
            componentName: component.name,
            elementUuid: tpl.uuid,
            elementName: getTplName(tpl),
          });
        }
      }
    }
  };
  for (const component of site.components) {
    scanTpl(component, component.tplTree);
  }
  return entries;
}

export function buildImageAssetSummary(
  site: Site,
  asset: ImageAsset,
): ImageAssetSummary {
  const [usages] = extractImageAssetUsages(site, asset);
  const seen = new Set<string>();
  const usedBy: ImageAssetUsageEntry[] = [];
  const push = (entry: ImageAssetUsageEntry) => {
    const key = `${entry.usageType}|${entry.componentUuid ?? ""}|${entry.elementUuid ?? ""}|${entry.mixinUuid ?? ""}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    usedBy.push(entry);
  };
  for (const usage of usages) {
    if (usage.type === "tpl-image") {
      push({
        usageType: "tpl-image",
        componentUuid: usage.component.uuid,
        componentName: usage.component.name,
        elementUuid: usage.tpl.uuid,
        elementName: getTplName(usage.tpl),
      });
    } else if (usage.type === "tpl-rs") {
      push({
        usageType: "background",
        componentUuid: usage.component.uuid,
        componentName: usage.component.name,
        elementUuid: usage.tpl.uuid,
        elementName: getTplName(usage.tpl),
      });
    } else if (usage.type === "component-arg") {
      push({
        usageType: "component-arg",
        componentUuid: usage.component.uuid,
        componentName: usage.component.name,
        elementUuid: usage.tpl.uuid,
        elementName: getTplName(usage.tpl),
      });
    } else if (usage.type === "component-param") {
      push({
        usageType: "component-param",
        componentUuid: usage.component.uuid,
        componentName: usage.component.name,
      });
    } else if (usage.type === "mixin") {
      push({
        usageType: "mixin",
        mixinUuid: usage.mixin.uuid,
        mixinName: usage.mixin.name,
      });
    } else if (usage.type === "page-meta") {
      push({
        usageType: "page-meta",
      });
    }
  }
  for (const extra of collectExtraCssUsages(site, asset, seen)) {
    usedBy.push(extra);
  }
  return {
    __type: "ImageAsset",
    uuid: asset.uuid,
    cssVar: `--image-${asset.uuid}`,
    name: asset.name,
    type: asset.type === "icon" ? "icon" : "picture",
    width: asset.width ?? null,
    height: asset.height ?? null,
    aspectRatio: asset.aspectRatio ?? null,
    mimeType: inferImageMimeType(asset.dataUri),
    usedBy,
  };
}

export function normalizeAssetUuid(input: string): string {
  const trimmed = input.trim();
  const varMatch = trimmed.match(/^var\(\s*--image-([A-Za-z0-9_-]+)\s*\)$/);
  if (varMatch) {
    return varMatch[1];
  }
  if (trimmed.startsWith("--image-")) {
    return trimmed.slice("--image-".length);
  }
  return trimmed;
}

export function readImageAssetSourcesFromSite(
  site: Site,
  input: {
    assetUuids?: string[];
    cssVars?: string[];
    componentUuid?: string;
    type?: "picture" | "icon";
    all?: boolean;
  } = {},
): ImageAssetSource[] {
  const requestedUuids = new Set<string>([
    ...(input.assetUuids ?? []).map(normalizeAssetUuid),
    ...(input.cssVars ?? []).map(normalizeAssetUuid),
  ]);
  const hasExplicitIds = requestedUuids.size > 0;
  const results: ImageAssetSource[] = [];
  for (const asset of site.imageAssets) {
    if (input.type && asset.type !== input.type) {
      continue;
    }
    if (hasExplicitIds && !requestedUuids.has(asset.uuid)) {
      continue;
    }
    const summary = buildImageAssetSummary(site, asset);
    if (
      input.componentUuid &&
      !summary.usedBy.some((u) => u.componentUuid === input.componentUuid)
    ) {
      continue;
    }
    if (!hasExplicitIds && !input.componentUuid && !input.all) {
      continue;
    }
    results.push({
      ...summary,
      dataUri: asset.dataUri ?? null,
    });
  }
  return results;
}
