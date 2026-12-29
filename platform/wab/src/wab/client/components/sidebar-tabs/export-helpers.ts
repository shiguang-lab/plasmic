import { getUiLocale } from "@/wab/client/i18n";
import { translate } from "@/wab/client/i18n/locales";
import type { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import type { ViewCtx } from "@/wab/client/studio-ctx/view-ctx";
import { getFrameHeight, getFrameWidth } from "@/wab/shared/Arenas";
import { isTplImage, isTplTag, summarizeTpl } from "@/wab/shared/core/tpls";
import {
  areExportSettingsEqual,
  createDefaultExportSetting,
  dedupeExportRelativePath,
  defaultExportSuffix,
  formatExportRelativePath,
  parseExportSettings,
  serializeExportSettings,
  type ExportSetting,
  type LayerExportItem,
  type LayerExportPayload,
  type LayerExportProgress,
  type LayerExportResult,
} from "@/wab/shared/export-settings";
import * as Comlink from "comlink";
import {
  ArenaFrame,
  ImageAsset,
  TplNode,
  isKnownImageAssetRef,
} from "@/wab/shared/model/classes";
import { supportsExportSettings } from "@/wab/shared/model/bundle-schema";
import { notification } from "antd";
import { ok } from "neverthrow";
import { createStore } from "zustand/vanilla";

export interface ExportTarget {
  key: string;
  kind: "tpl" | "frame";
  frameUuid: string;
  elementUuid?: string;
  name: string;
  width: number;
  height: number;
  supportsSvg: boolean;
  svgSource?: string;
  isNestedChild: boolean;
  settings: ExportSetting[];
  node: TplNode | ArenaFrame;
}

export interface BatchExportDialogState {
  open: boolean;
  targets: ExportTarget[];
}

export const batchExportDialogStore = createStore<BatchExportDialogState>(
  () => ({
    open: false,
    targets: [],
  }),
);

export function openBatchExportDialog(targets: ExportTarget[]) {
  batchExportDialogStore.setState({ open: true, targets });
}

export function closeBatchExportDialog() {
  batchExportDialogStore.setState({ open: false, targets: [] });
}

export const localExportSettingsStore = createStore<{ version: number }>(
  () => ({ version: 0 }),
);

const LOCAL_EXPORT_STORAGE_PREFIX = "plasmic:layer-export-settings:v1:";
const localExportFallbackMemory = new Map<string, Record<string, string>>();

export function isServerExportSettingsSupported(studioCtx: StudioCtx): boolean {
  return supportsExportSettings(studioCtx.appCtx.lastBundleVersion);
}

function readLocalExportSettingsMap(
  projectId: string,
): Record<string, string> {
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(
        `${LOCAL_EXPORT_STORAGE_PREFIX}${projectId}`,
      );
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          return parsed;
        }
      }
    } catch {
      // Fall back to in-memory map if storage is unavailable.
    }
  }
  return localExportFallbackMemory.get(projectId) ?? {};
}

function writeLocalExportSettingsMap(
  projectId: string,
  map: Record<string, string>,
): void {
  localExportFallbackMemory.set(projectId, map);
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(
      `${LOCAL_EXPORT_STORAGE_PREFIX}${projectId}`,
      JSON.stringify(map),
    );
  } catch {
    // Keep in-memory copy if storage quota or private mode blocks writes.
  }
}

function readTargetExportSettings(
  studioCtx: StudioCtx,
  targetKey: string,
  node: TplNode | ArenaFrame,
): ExportSetting[] {
  if (isServerExportSettingsSupported(studioCtx)) {
    return parseExportSettings(node.exportSettings);
  }
  const map = readLocalExportSettingsMap(studioCtx.siteInfo.id);
  return parseExportSettings(map[targetKey] ?? null);
}

export function isDesktopExportAvailable(studioCtx: StudioCtx): boolean {
  return Boolean(studioCtx.appCtx.topFrameApi?.exportLayers);
}

export function isLayerExportAvailable(studioCtx: StudioCtx): boolean {
  return isDesktopExportAvailable(studioCtx) || typeof document !== "undefined";
}

export async function runLayerExport(
  studioCtx: StudioCtx,
  payload: LayerExportPayload,
): Promise<LayerExportResult> {
  const api = studioCtx.appCtx.topFrameApi;
  if (api?.exportLayers) {
    return api.exportLayers(payload);
  }
  const { runWebExportLayers } = await import(
    "@/wab/client/components/sidebar-tabs/web-layer-export"
  );
  return runWebExportLayers(studioCtx, payload);
}

export async function cancelLayerExportRequest(
  studioCtx: StudioCtx,
  requestId: string,
): Promise<boolean> {
  const api = studioCtx.appCtx.topFrameApi;
  if (api?.cancelLayerExport) {
    return api.cancelLayerExport(requestId);
  }
  const { cancelWebLayerExport } = await import(
    "@/wab/client/components/sidebar-tabs/web-layer-export"
  );
  return cancelWebLayerExport(requestId);
}

export function subscribeLayerExportProgressEvents(
  studioCtx: StudioCtx,
  listener: (progress: LayerExportProgress) => void,
): () => void {
  const api = studioCtx.appCtx.topFrameApi;
  if (api?.subscribeLayerExportProgress) {
    let active = true;
    const promise = api.subscribeLayerExportProgress(
      Comlink.proxy((next) => {
        if (active) {
          listener(next);
        }
      }),
    );
    return () => {
      active = false;
      promise.then(
        (dispose) => dispose(),
        () => undefined,
      );
    };
  }
  let active = true;
  let webUnsub: (() => void) | undefined;
  void import("@/wab/client/components/sidebar-tabs/web-layer-export").then(
    ({ subscribeWebLayerExportProgress }) => {
      if (active) {
        webUnsub = subscribeWebLayerExportProgress(listener);
      }
    },
  );
  return () => {
    active = false;
    webUnsub?.();
  };
}

function detectSvgForTpl(
  viewCtx: ViewCtx,
  tpl: TplNode,
): { supportsSvg: boolean; svgSource?: string } {
  try {
    if (isTplImage(tpl)) {
      const effective = viewCtx.effectiveCurrentVariantSetting(tpl);
      const srcExpr = effective.attrs?.src;
      if (isKnownImageAssetRef(srcExpr)) {
        const asset = srcExpr.asset as ImageAsset;
        const uri = asset.dataUri ?? "";
        if (
          uri.startsWith("data:image/svg+xml") ||
          /\.svg([?#]|$)/i.test(uri) ||
          asset.type === "icon"
        ) {
          return { supportsSvg: true, svgSource: uri || undefined };
        }
      }
    }
    const maybeVal = viewCtx.renderState.tpl2bestVal(
      tpl,
      viewCtx.focusedCloneKey(),
    );
    const doms = maybeVal
      ? viewCtx.renderState.sel2dom(maybeVal, viewCtx.canvasCtx)
      : undefined;
    const dom = doms?.[0];
    if (dom instanceof Element) {
      const tag = dom.tagName.toLowerCase();
      if (tag === "svg") {
        return { supportsSvg: true };
      }
      if (tag === "img") {
        const src = dom.getAttribute("src") ?? "";
        if (src.startsWith("data:image/svg+xml") || /\.svg([?#]|$)/i.test(src)) {
          return { supportsSvg: true, svgSource: src };
        }
      }
      if (
        dom.querySelectorAll("svg").length === 1 &&
        (dom.textContent ?? "").trim() === ""
      ) {
        return { supportsSvg: true };
      }
      if (
        dom.querySelectorAll("img").length === 1 &&
        (dom.textContent ?? "").trim() === ""
      ) {
        const src = dom.querySelector("img")?.getAttribute("src") ?? "";
        if (src.startsWith("data:image/svg+xml") || /\.svg([?#]|$)/i.test(src)) {
          return { supportsSvg: true, svgSource: src };
        }
      }
    }
  } catch {
    // Non-fatal detection error; SVG export falls back to disabled.
  }
  return { supportsSvg: false };
}

function measureTplSize(
  viewCtx: ViewCtx,
  tpl: TplNode,
): { width: number; height: number } {
  try {
    const maybeVal = viewCtx.renderState.tpl2bestVal(
      tpl,
      viewCtx.focusedCloneKey(),
    );
    const doms = maybeVal
      ? viewCtx.renderState.sel2dom(maybeVal, viewCtx.canvasCtx)
      : undefined;
    const rects = (doms ?? [])
      .filter((d): d is Element => d instanceof Element)
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0);
    if (rects.length) {
      const minX = Math.min(...rects.map((r) => r.left));
      const minY = Math.min(...rects.map((r) => r.top));
      const maxX = Math.max(...rects.map((r) => r.right));
      const maxY = Math.max(...rects.map((r) => r.bottom));
      return {
        width: Math.max(1, Math.round(maxX - minX)),
        height: Math.max(1, Math.round(maxY - minY)),
      };
    }
  } catch {
    // Ignore measurement errors on unmounted nodes.
  }
  return { width: 100, height: 100 };
}

function hasAncestorInSet(tpl: TplNode, selectedSet: Set<TplNode>): boolean {
  let cursor = tpl.parent;
  while (cursor) {
    if (selectedSet.has(cursor)) {
      return true;
    }
    cursor = cursor.parent;
  }
  return false;
}

function tplDisplayName(tpl: TplNode): string {
  if (isTplTag(tpl) && tpl.name?.trim()) {
    return tpl.name.trim();
  }
  return summarizeTpl(tpl);
}

export function buildTplExportTargets(
  viewCtx: ViewCtx,
  tpls: readonly TplNode[],
  _revisionKey?: string,
): ExportTarget[] {
  const frame = viewCtx.arenaFrame();
  const uniqueTpls = [...new Set(tpls)];
  const selectedSet = new Set(uniqueTpls);
  return uniqueTpls.map((tpl) => {
    const size = measureTplSize(viewCtx, tpl);
    const svg = detectSvgForTpl(viewCtx, tpl);
    const key = `tpl:${frame.uuid}:${tpl.uuid}`;
    return {
      key,
      kind: "tpl",
      frameUuid: frame.uuid,
      elementUuid: tpl.uuid,
      name: tplDisplayName(tpl),
      width: size.width,
      height: size.height,
      supportsSvg: true,
      svgSource: svg.svgSource,
      isNestedChild: hasAncestorInSet(tpl, selectedSet),
      settings: readTargetExportSettings(viewCtx.studioCtx, key, tpl),
      node: tpl,
    };
  });
}

export function buildFrameExportTargets(
  studioCtx: StudioCtx,
  frames: readonly ArenaFrame[],
  _revisionKey?: string,
): ExportTarget[] {
  const uniqueFrames = [...new Set(frames)];
  return uniqueFrames.map((frame) => {
    const name = studioCtx.tplMgr().describeArenaFrame(frame) || frame.name || "Artboard";
    const key = `frame:${frame.uuid}`;
    return {
      key,
      kind: "frame",
      frameUuid: frame.uuid,
      name,
      width: Math.max(1, getFrameWidth(frame)),
      height: Math.max(1, getFrameHeight(frame)),
      supportsSvg: true,
      isNestedChild: false,
      settings: readTargetExportSettings(studioCtx, key, frame),
      node: frame,
    };
  });
}

export function getActiveSelectionExportTargets(
  studioCtx: StudioCtx,
): ExportTarget[] {
  const selection = studioCtx.selectionStore.getState();
  if (selection.frames.length > 0) {
    const frames = selection.frames
      .map((ref) => studioCtx.modelSnapshots.resolve(ref))
      .filter((f): f is ArenaFrame => Boolean(f));
    return buildFrameExportTargets(studioCtx, frames);
  }
  const focusedVc = studioCtx.focusedViewCtx();
  if (focusedVc) {
    const tpls = focusedVc.focusedTpls();
    if (tpls.length > 0) {
      return buildTplExportTargets(focusedVc, tpls);
    }
    return buildFrameExportTargets(studioCtx, [focusedVc.arenaFrame()]);
  }
  const currentFrame = studioCtx.activeCanvasFrame;
  if (currentFrame) {
    return buildFrameExportTargets(studioCtx, [currentFrame]);
  }
  return [];
}

export function resolveSharedExportSettings(targets: readonly ExportTarget[]): {
  settings: ExportSetting[];
  mixed: boolean;
} {
  if (!targets.length) {
    return { settings: [], mixed: false };
  }
  const first = targets[0].settings;
  for (let i = 1; i < targets.length; i += 1) {
    if (!areExportSettingsEqual(first, targets[i].settings)) {
      return { settings: [], mixed: true };
    }
  }
  return { settings: first, mixed: false };
}

export function nextDefaultExportSetting(
  existing: readonly ExportSetting[],
): ExportSetting {
  const usedScales = new Set<number>();
  for (const s of existing) {
    if (s.constraint.type === "scale") {
      usedScales.add(s.constraint.value);
    }
  }
  let scale = 1;
  while (usedScales.has(scale)) {
    scale += 1;
  }
  return createDefaultExportSetting({
    constraint: { type: "scale", value: scale },
    suffix: defaultExportSuffix({ type: "scale", value: scale }),
    format: "png",
  });
}

export async function saveExportSettingsOnTargets(
  studioCtx: StudioCtx,
  targets: readonly ExportTarget[],
  updater: (current: ExportSetting[]) => ExportSetting[],
): Promise<void> {
  if (!targets.length) {
    return;
  }
  if (!isServerExportSettingsSupported(studioCtx)) {
    const projectId = studioCtx.siteInfo.id;
    const map = { ...readLocalExportSettingsMap(projectId) };
    for (const target of targets) {
      const current = parseExportSettings(map[target.key] ?? null);
      const next = updater(current);
      const serialized = serializeExportSettings(next);
      if (serialized) {
        map[target.key] = serialized;
      } else {
        delete map[target.key];
      }
    }
    writeLocalExportSettingsMap(projectId, map);
    localExportSettingsStore.setState((state) => ({
      version: state.version + 1,
    }));
    return;
  }
  await studioCtx.change(() => {
    for (const target of targets) {
      const current = parseExportSettings(target.node.exportSettings);
      const next = updater(current);
      target.node.exportSettings = serializeExportSettings(next);
    }
    return ok();
  });
}

export function buildLayerExportItems(
  targets: readonly ExportTarget[],
  overrideSettings?: readonly ExportSetting[],
): LayerExportItem[] {
  const usedPaths = new Set<string>();
  const items: LayerExportItem[] = [];
  for (const target of targets) {
    const settings =
      overrideSettings !== undefined
        ? overrideSettings
        : target.settings.length > 0
          ? target.settings
          : [createDefaultExportSetting()];
    for (const setting of settings) {
      const rawRelative = formatExportRelativePath(
        target.name,
        setting,
        target.kind === "frame" ? "Artboard" : "Layer",
      );
      const relativePath = dedupeExportRelativePath(rawRelative, usedPaths);
      items.push({
        id: `${target.key}:${setting.id}`,
        name: target.name,
        relativePath,
        frameUuid: target.frameUuid,
        ...(target.elementUuid ? { elementUuid: target.elementUuid } : {}),
        format: setting.format,
        constraint: setting.constraint,
        colorProfile: setting.colorProfile,
        imageResampling: setting.imageResampling,
        contentsOnly: setting.format === "pdf" ? false : setting.contentsOnly,
        includeBoundingBox: setting.includeBoundingBox,
        svgIdAttribute: setting.svgIdAttribute,
        svgOutlineText: setting.svgOutlineText,
        backgroundColor: setting.backgroundColor ?? null,
        quality: setting.quality,
        baseWidth: target.width,
        baseHeight: target.height,
        ...(setting.format === "svg" && target.svgSource
          ? { svgSource: target.svgSource }
          : {}),
      });
    }
  }
  return items;
}

export async function runTargetsExport(
  studioCtx: StudioCtx,
  targets: readonly ExportTarget[],
  opts?: {
    overrideSettings?: readonly ExportSetting[];
    zip?: boolean;
    mergePdf?: boolean;
    defaultName?: string;
    requestId?: string;
  },
): Promise<LayerExportResult | null> {
  const locale = getUiLocale();
  if (!isLayerExportAvailable(studioCtx)) {
    notification.warning({
      message: translate(locale, "Export unavailable"),
      description: translate(
        locale,
        "Layer export is available in the desktop app.",
      ),
    });
    return null;
  }
  const items = buildLayerExportItems(targets, opts?.overrideSettings);
  if (!items.length) {
    return null;
  }
  const result = await runLayerExport(studioCtx, {
    requestId: opts?.requestId,
    mode: "save",
    items,
    zip: opts?.zip,
    mergePdf: opts?.mergePdf,
    defaultName:
      opts?.defaultName ||
      (targets.length === 1 ? targets[0].name : "Exports"),
  });
  if (result.canceled) {
    return result;
  }
  const okCount = result.exported?.length ?? 0;
  const failCount = result.failed?.length ?? 0;
  if (failCount === 0 && okCount > 0) {
    notification.success({
      message: translate(locale, "Export complete"),
      description:
        okCount === 1
          ? result.exported![0].relativePath
          : translate(locale, "Exported {count} files", { count: okCount }),
    });
  } else if (okCount > 0 && failCount > 0) {
    notification.warning({
      message: translate(locale, "Export partially completed"),
      description: translate(
        locale,
        "Exported {ok} files, {failed} failed",
        { ok: okCount, failed: failCount },
      ),
    });
  } else if (failCount > 0) {
    notification.error({
      message: translate(locale, "Export failed"),
      description: result.failed![0].error,
    });
  }
  return result;
}

export async function copyTargetAsPng(
  studioCtx: StudioCtx,
  target: ExportTarget,
): Promise<void> {
  const locale = getUiLocale();
  if (!isLayerExportAvailable(studioCtx)) {
    notification.warning({
      message: translate(locale, "Export unavailable"),
      description: translate(
        locale,
        "Layer export is available in the desktop app.",
      ),
    });
    return;
  }
  const setting = createDefaultExportSetting({
    format: "png",
    constraint: { type: "scale", value: 2 },
    contentsOnly: true,
    includeBoundingBox: false,
  });
  const [item] = buildLayerExportItems([target], [setting]);
  try {
    await runLayerExport(studioCtx, { mode: "clipboard", items: [item] });
    notification.success({
      message: translate(locale, "Copied as PNG"),
      description: target.name,
    });
  } catch (error) {
    notification.error({
      message: translate(locale, "Copy failed"),
      description: error instanceof Error ? error.message : String(error),
    });
  }
}
