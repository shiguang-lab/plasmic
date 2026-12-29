import { translate, translateUiLabel } from "@/wab/client/i18n/locales";

import { CENTERED_FRAME_PADDING } from "@/wab/client/ClientConstants";
import {
  PasteArgs,
  PasteResult,
  PLASMIC_CLIPBOARD_FORMAT,
} from "@/wab/client/clipboard/common";
import { SiteOps } from "@/wab/client/components/canvas/site-ops";
import { confirm } from "@/wab/client/components/quick-modals";
import { ImageAssetOpts, ResizableImage } from "@/wab/client/dom-utils";
import {
  createImageAssets,
  createNodeAssets,
  renameImageAssets,
  uploadFigmaImages,
  uploadNodeImages,
} from "@/wab/client/figma-importer/assets";
import { SceneNode } from "@/wab/client/figma-importer/plugin-types";
import { fromFigmaComponentToTplProps } from "@/wab/client/figma-importer/props";
import { getAllSlotsInNode } from "@/wab/client/figma-importer/slots";
import {
  filterValidCodeComponentStyles,
  flattenStyles,
  styleForBlendMixin,
  styleForCornerMixin,
  styleForDefaultFrameMixin,
  styleForDefaultShapeMixin,
  styleForLayoutMixin,
  styleForLayoutMixinAndConstraintMixin,
  styleForRectangleCornerMixin,
  styleForTextNode,
  styleForTextRun,
} from "@/wab/client/figma-importer/styles";
import {
  FigmaClipboard,
  FigmaData,
  Serializable,
  Style,
} from "@/wab/client/figma-importer/types";
import {
  findMappedComponent,
  getLayoutParent,
  isFigmaData,
  rgbToString,
  transformToMatrix,
  wrapInBox,
  wrapTplNodes,
} from "@/wab/client/figma-importer/utils";
import { getUiLocale } from "@/wab/client/i18n";
import { UiText } from "@/wab/client/i18n/UiText";
import { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import { unwrap } from "@/wab/commons/neverthrow-utils";
import {
  deriveInitFrameSettings,
  ensureActivatedScreenVariantsForFrameByWidth,
  FrameViewMode,
  getArenaFrames,
  isMixedArena,
} from "@/wab/shared/Arenas";
import { DEFAULT_MARGIN_FOR_NEW_FRAMES } from "@/wab/shared/canvas-constants";
import { extractUsedFontsFromComponents } from "@/wab/shared/codegen/fonts";
import { toVarName } from "@/wab/shared/codegen/util";
import {
  assert,
  crunch,
  ensure,
  swallow,
  swallowAsync,
  tuple,
  uniqueNameFromSet,
  withoutNilTuples,
} from "@/wab/shared/common";
import {
  GlobalVariantFrame,
  RootComponentVariantFrame,
} from "@/wab/shared/component-frame";
import {
  ComponentType,
  isContextCodeComponent,
  isReusableComponent,
  PageComponent,
} from "@/wab/shared/core/components";
import { codeLit } from "@/wab/shared/core/exprs";
import { ImageAssetType } from "@/wab/shared/core/image-asset-type";
import { mkImageAssetRef } from "@/wab/shared/core/image-assets";
import { getPageArena } from "@/wab/shared/core/sites";
import { mkRuleSet } from "@/wab/shared/core/styles";
import {
  flattenTpls,
  isTplNamable,
  isTplTag,
  isTplVariantable,
  mkTplComponentX,
  mkTplTagX,
  TplTagType,
  trackComponentRoot,
} from "@/wab/shared/core/tpls";
import { parseCssNumericNew } from "@/wab/shared/css";
import { ARENA_LOWER } from "@/wab/shared/Labels";
import {
  Arena,
  ArenaFrame,
  ensureKnownTplTag,
  ImageAsset,
  RawText,
  Site,
  StyleMarker,
  TplComponent,
  TplNode,
  TplTag,
} from "@/wab/shared/model/classes";
import { RSH } from "@/wab/shared/RuleSetHelpers";
import { setPageSizeType } from "@/wab/shared/sizingutils";
import { WaitForClipError } from "@/wab/shared/UserError";
import { VariantTplMgr } from "@/wab/shared/VariantTplMgr";
import { notification } from "antd";
import { isString } from "lodash";
import { ok } from "neverthrow";
import React from "react";
import { Matrix } from "transformation-matrix";

export async function pasteFromFigma(
  text: string,
  { studioCtx, cursorClientPt, insertRelLoc }: PasteArgs,
): Promise<PasteResult> {
  const figmaData = await studioCtx.app.withSpinner(
    readFigmaClipboard(studioCtx, text),
  );
  if (!figmaData) {
    return {
      handled: false,
    };
  }

  const replaceComponentInstances = !!(await confirm({
    message: (
      <>
        <p>
          {" "}
          <UiText
            message={
              "Figma components instances can be converted into existing components of the same name, in your Plasmic project, including code components. If there's no component of the same name, it will be converted into basic elements."
            }
          />{" "}
        </p>
        <p>
          <UiText
            message={"Try converting Figma components to Plasmic components?"}
          />
        </p>
        <a
          href="https://docs.plasmic.app/learn/importing-from-figma/#converting-component-instances"
          target="_blank"
        >
          <UiText message={"Learn more."} />
        </a>
      </>
    ),
    confirmLabel: translate(
      getUiLocale(),
      "Yes, use existing Plasmic components",
    ),
    cancelLabel: translate(getUiLocale(), "No, use basic elements"),
  }));

  return insertFigmaData(
    figmaData,
    { studioCtx, cursorClientPt, insertRelLoc },
    replaceComponentInstances,
  );
}

export async function insertFigmaData(
  figmaData: FigmaClipboard,
  { studioCtx, cursorClientPt, insertRelLoc }: PasteArgs,
  replaceComponentInstances: boolean,
  newArenaName?: string,
  createNewFrame = false,
): Promise<PasteResult> {
  const showFigmaError = () => {
    notification.error({
      message: translate(getUiLocale(), "No Figma layers to paste"),
      description: translate(
        getUiLocale(),
        "This could happen if (for example) the entire selection was invisible in Figma. If you aren't expecting this behavior, please share the Figma file with team@plasmic.app.",
      ),
    });
  };
  const vc = studioCtx.focusedViewCtx();
  if (vc && !createNewFrame) {
    return {
      handled: true,
      success: unwrap(
        await studioCtx.change(() => {
          const maybeNode = tplNodeFromFigmaData(
            studioCtx,
            vc.variantTplMgr(),
            studioCtx.site,
            studioCtx.siteOps(),
            figmaData.nodes,
            figmaData.uploadedImages,
            figmaData.nodeImages,
            figmaData.imagesToRename,
            replaceComponentInstances,
          );
          if (maybeNode) {
            const pasteSuccess = vc
              .getViewOps()
              .pasteNode(maybeNode, cursorClientPt, undefined, insertRelLoc);
            if (pasteSuccess) {
              extractUsedFontsFromComponents(studioCtx.site, [
                vc.component,
              ]).forEach((usage) =>
                studioCtx.fontManager.loadFont(studioCtx, usage.fontFamily),
              );
              return ok(true);
            } else {
              assert(!newArenaName, "Could not insert Figma file layers");
              return ok(false);
            }
          } else {
            assert(!newArenaName, "Figma file has no supported visible layers");
            showFigmaError();
            return ok(false);
          }
        }),
      ),
    };
  } else {
    // No existing artboard, so paste the Figma content as its own artboard
    const arena = studioCtx.currentArena;
    if (!isMixedArena(arena) && !newArenaName) {
      notification.error({
        message: translate(
          getUiLocale(),
          "Please select where you want to paste. (If you want to paste multiple Figma artboards, create a {part1}.)",
          { part1: translateUiLabel(getUiLocale(), ARENA_LOWER) },
        ),
      });
      return {
        handled: true,
        success: false,
      };
    }

    return {
      handled: true,
      success: unwrap(
        await studioCtx.change(() => {
          const targetArena = isMixedArena(arena)
            ? arena
            : studioCtx.tplMgr().addArena(newArenaName);
          if (targetArena !== arena) {
            studioCtx.switchToArena(targetArena);
          }
          const newComponent = studioCtx
            .tplMgr()
            .addComponent({ type: ComponentType.Frame });
          const newFrame = studioCtx
            .siteOps()
            .createNewFrameForMixedArena(newComponent);
          if (newArenaName) {
            newFrame.name = newArenaName;
          }
          const tplMgr = studioCtx.tplMgr();
          const vtm = new VariantTplMgr(
            [new RootComponentVariantFrame(newFrame)],
            studioCtx.site,
            studioCtx.tplMgr(),
            new GlobalVariantFrame(studioCtx.site, newFrame),
          );
          const maybeNode = tplNodeFromFigmaData(
            studioCtx,
            vtm,
            studioCtx.site,
            studioCtx.siteOps(),
            figmaData.nodes,
            figmaData.uploadedImages,
            figmaData.nodeImages,
            figmaData.imagesToRename,
            replaceComponentInstances,
          );
          if (!maybeNode) {
            assert(!newArenaName, "Figma file has no supported visible layers");
            // Paste was unsuccessful, so delete the new frame / component we made :-/
            tplMgr.removeExistingArenaFrame(targetArena, newFrame, {
              pruneUnnamedComponent: true,
            });
            showFigmaError();
            return ok(false);
          }
          newComponent.tplTree = maybeNode;
          trackComponentRoot(newComponent);
          if (isTplVariantable(newComponent.tplTree)) {
            const rsh = RSH(
              vtm.ensureBaseVariantSetting(newComponent.tplTree).rs,
              newComponent.tplTree,
            );
            const widthParsed = parseCssNumericNew(rsh.get("width"));
            const heightParsed = parseCssNumericNew(rsh.get("height"));
            if (
              widthParsed &&
              widthParsed.units === "px" &&
              heightParsed &&
              heightParsed.units === "px"
            ) {
              const width = widthParsed.num;
              const height = heightParsed.num;
              const area = width * height;
              if (area >= 400 * 700) {
                // We're just going to guess that a frame of at least iphone size
                // is a "page". We set frame to stretch mode, and set the root
                // element dimensions to stretch instead
                newFrame.width = width;
                newFrame.height = height;
                newFrame.viewMode = FrameViewMode.Stretch;
                rsh.set("width", "stretch");
                rsh.set("height", "stretch");
              } else {
                newFrame.width = width + CENTERED_FRAME_PADDING * 2;
                newFrame.height = height + CENTERED_FRAME_PADDING * 2;
              }
            }
          }
          studioCtx.setStudioFocusOnFrame({ frame: newFrame, autoZoom: true });
          extractUsedFontsFromComponents(studioCtx.site, [
            newComponent,
          ]).forEach((usage) =>
            studioCtx.fontManager.loadFont(studioCtx, usage.fontFamily),
          );
          return ok(true);
        }),
      ),
    };
  }
}

export type FigmaPageInput = {
  pageName: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  figmaData: FigmaClipboard;
};

export type FigmaArenaInput = {
  arenaName: string;
  layers: FigmaPageInput[];
};

/**
 * Creates one MixedArena per imported Figma page and one Plasmic Page
 * component per top-level layer within that Figma page, preserving relative
 * canvas positions. When importing into a project without existing pages (or
 * into a single-column page layout), sizes each imported PageArena frame to
 * its own dimensions instead of reusing the first page's dimensions.
 */
export async function insertFigmaPages(
  studioCtx: StudioCtx,
  arenas: FigmaArenaInput[],
): Promise<string[]> {
  return unwrap(
    await studioCtx.change(() => {
      const tplMgr = studioCtx.tplMgr();
      const insertPt = studioCtx.currentViewportMidpt();
      const importedPages: string[] = [];
      const hadSitePages = studioCtx.site.pageArenas.length > 0;
      let firstArena: Arena | undefined;

      for (const arenaInput of arenas) {
        const targetArena = tplMgr.addArena(arenaInput.arenaName);
        const createdFrames: {
          mixedFrame: ArenaFrame;
          x?: number;
          y?: number;
        }[] = [];

        for (const item of arenaInput.layers) {
          const safeName = item.pageName.trim() || "Page";
          const page = tplMgr.addComponent({
            name: safeName,
            type: ComponentType.Page,
          }) as PageComponent;
          const pageArena = getPageArena(studioCtx.site, page);
          const pageFrame = pageArena ? getArenaFrames(pageArena)[0] : undefined;
          const frame =
            pageFrame ??
            tplMgr.addNewMixedArenaFrame(targetArena, page.name, page, {
              viewMode: FrameViewMode.Stretch,
              insertPt,
            });
          const vtm = new VariantTplMgr(
            [new RootComponentVariantFrame(frame)],
            studioCtx.site,
            tplMgr,
            new GlobalVariantFrame(studioCtx.site, frame),
          );
          const maybeNode = tplNodeFromFigmaData(
            studioCtx,
            vtm,
            studioCtx.site,
            studioCtx.siteOps(),
            item.figmaData.nodes,
            item.figmaData.uploadedImages,
            item.figmaData.nodeImages,
            item.figmaData.imagesToRename,
            false,
            true,
          );
          if (!maybeNode) {
            if (frame !== pageFrame) {
              tplMgr.removeExistingArenaFrame(targetArena, frame, {
                pruneUnnamedComponent: false,
              });
            }
            tplMgr.removeComponent(page);
            continue;
          }
          page.tplTree = maybeNode;
          trackComponentRoot(page);

          let frameWidth: number | undefined;
          let frameHeight: number | undefined;
          if (isTplVariantable(page.tplTree)) {
            const rsh = RSH(
              vtm.ensureBaseVariantSetting(page.tplTree).rs,
              page.tplTree,
            );
            const widthParsed = parseCssNumericNew(rsh.get("width"));
            const heightParsed = parseCssNumericNew(rsh.get("height"));
            if (
              widthParsed?.units === "px" &&
              widthParsed.num > 0 &&
              heightParsed?.units === "px" &&
              heightParsed.num > 0
            ) {
              frameWidth = Math.round(widthParsed.num);
              frameHeight = Math.round(heightParsed.num);
            }
          }
          if (item.width && item.width > 0) {
            frameWidth =
              frameWidth === undefined
                ? Math.round(item.width)
                : Math.max(frameWidth, Math.round(item.width));
          }
          if (item.height && item.height > 0) {
            frameHeight =
              frameHeight === undefined
                ? Math.round(item.height)
                : Math.max(frameHeight, Math.round(item.height));
          }
          const derived = deriveInitFrameSettings(
            studioCtx.site,
            targetArena,
            page,
          );
          const width = frameWidth ?? derived.width ?? 1440;
          const height = frameHeight ?? derived.height ?? 900;
          // Plasmic requires Page roots to stay `stretch` with Stretch frame
          // viewMode (see fixupFrameViewModeByRootSize). For static Figma
          // boards whose direct children are all `position: absolute`, wrap
          // the board in an outer `stretch` root so the board keeps its fixed
          // pixel box, background, border radius, and overflow intact at every
          // viewport size without triggering Centered frame padding.
          const variantableChildren = isTplTag(page.tplTree)
            ? page.tplTree.children.filter(isTplVariantable)
            : [];
          const hasOnlyAbsoluteChildren =
            variantableChildren.length > 0 &&
            variantableChildren.every(
              (child) =>
                RSH(vtm.ensureBaseVariantSetting(child).rs, child).get(
                  "position",
                ) === "absolute",
            );
          if (hasOnlyAbsoluteChildren && isTplVariantable(page.tplTree)) {
            const boardNode = page.tplTree;
            const boardRsh = RSH(
              vtm.ensureBaseVariantSetting(boardNode).rs,
              boardNode,
            );
            boardRsh.set("position", "relative");
            boardRsh.clear("top");
            boardRsh.clear("left");
            boardRsh.set("width", `${width}px`);
            boardRsh.set("height", `${height}px`);
            const wrapper = mkTplTagX("div", { name: safeName }, [boardNode]);
            RSH(vtm.ensureBaseVariantSetting(wrapper).rs, wrapper).set(
              "display",
              "block",
            );
            page.tplTree = wrapper;
            trackComponentRoot(page);
          }
          setPageSizeType(page, "stretch");
          if (pageArena) {
            for (const row of pageArena.matrix.rows) {
              if (row.cols.length > 0) {
                if (!hadSitePages) {
                  row.cols.splice(1);
                }
                if (row.cols.length === 1) {
                  const singleFrame = row.cols[0].frame;
                  singleFrame.viewMode = FrameViewMode.Stretch;
                  singleFrame.width = width;
                  singleFrame.height = height;
                  ensureActivatedScreenVariantsForFrameByWidth(
                    studioCtx.site,
                    singleFrame,
                  );
                }
              }
            }
          }

          const mixedFrame =
            frame === pageFrame
              ? tplMgr.addNewMixedArenaFrame(targetArena, page.name, page, {
                  viewMode: FrameViewMode.Stretch,
                  width,
                  height,
                  insertPt,
                })
              : frame;
          mixedFrame.viewMode = FrameViewMode.Stretch;
          mixedFrame.width = width;
          mixedFrame.height = height;
          ensureActivatedScreenVariantsForFrameByWidth(
            studioCtx.site,
            mixedFrame,
          );
          createdFrames.push({ mixedFrame, x: item.x, y: item.y });

          extractUsedFontsFromComponents(studioCtx.site, [page]).forEach(
            (usage) =>
              studioCtx.fontManager.loadFont(studioCtx, usage.fontFamily),
          );
          importedPages.push(page.name);
        }

        if (createdFrames.length === 0) {
          tplMgr.removeArena(targetArena);
          continue;
        }

        const hasFigmaCoords = createdFrames.every(
          (entry) =>
            typeof entry.x === "number" &&
            Number.isFinite(entry.x) &&
            typeof entry.y === "number" &&
            Number.isFinite(entry.y),
        );
        if (hasFigmaCoords) {
          const minX = Math.min(...createdFrames.map((entry) => entry.x!));
          const minY = Math.min(...createdFrames.map((entry) => entry.y!));
          const maxX = Math.max(
            ...createdFrames.map(
              (entry) => entry.x! + entry.mixedFrame.width,
            ),
          );
          const maxY = Math.max(
            ...createdFrames.map(
              (entry) => entry.y! + (entry.mixedFrame.height ?? 0),
            ),
          );
          const offsetX = insertPt.x - (maxX - minX) / 2 - minX;
          const offsetY = insertPt.y - (maxY - minY) / 2 - minY;
          for (const entry of createdFrames) {
            entry.mixedFrame.left = Math.round(entry.x! + offsetX);
            entry.mixedFrame.top = Math.round(entry.y! + offsetY);
          }
        } else {
          let rowTop = 0;
          let nextLeft = 0;
          for (let i = 0; i < createdFrames.length; i++) {
            const { mixedFrame } = createdFrames[i];
            if (i === 0) {
              rowTop = mixedFrame.top ?? 0;
              nextLeft =
                (mixedFrame.left ?? 0) +
                mixedFrame.width +
                DEFAULT_MARGIN_FOR_NEW_FRAMES;
            } else {
              mixedFrame.top = rowTop;
              mixedFrame.left = nextLeft;
              nextLeft += mixedFrame.width + DEFAULT_MARGIN_FOR_NEW_FRAMES;
            }
          }
        }

        firstArena ??= targetArena;
      }

      if (firstArena) {
        studioCtx.switchToArena(firstArena);
      }
      return ok(importedPages);
    }),
  );
}

async function readFigmaClipboard(
  sc: StudioCtx,
  clipboardText: string,
): Promise<FigmaClipboard | null> {
  const figmaData = await getFigmaData(sc, clipboardText);
  if (!figmaData) {
    return null;
  }

  const uploadedImages = await uploadFigmaImages(figmaData, sc.appCtx);
  const { nodes, imagesToRename } = denormalizeFigmaData(figmaData);
  const nodeImages = await uploadNodeImages(nodes, sc.appCtx);

  return {
    nodes,
    uploadedImages,
    nodeImages,
    imagesToRename,
  };
}

async function getFigmaData(sc: StudioCtx, clipboardText: string) {
  const figmaData = figmaDataFromStr(clipboardText);
  if (figmaData) {
    return figmaData;
  }

  const clipId = figmaClipIdFromStr(clipboardText);
  if (!clipId) {
    return undefined;
  }

  const getClipResponse = await swallowAsync(sc.appCtx.api.getClip(clipId));
  if (!getClipResponse) {
    throw new WaitForClipError();
  }

  return figmaDataFromStr(getClipResponse.content);
}

function figmaClipIdFromStr(clipboardText: string): string | undefined {
  const maybeFigmaKey = swallow(() => JSON.parse(clipboardText));
  if (!maybeFigmaKey) {
    return undefined;
  }
  if (maybeFigmaKey.__clipType !== PLASMIC_CLIPBOARD_FORMAT) {
    return undefined;
  }
  return maybeFigmaKey.clipId;
}

const figmaDataFromStr = (figmaDataStr: string): FigmaData | undefined => {
  try {
    const maybeFigmaData = JSON.parse(figmaDataStr);
    if (isFigmaData(maybeFigmaData)) {
      return maybeFigmaData;
    }
    return;
  } catch (e) {
    return;
  }
};

export const tplNodeFromFigmaData = (
  studioCtx: StudioCtx,
  vtm: VariantTplMgr,
  site: Site,
  siteOps: SiteOps,
  nodes: Array<SceneNode>,
  uploadedImages: Map<
    string,
    { imageResult: ResizableImage; opts: ImageAssetOpts }
  >,
  nodeImages: Map<
    SceneNode,
    { imageResult: ResizableImage; opts: ImageAssetOpts }
  >,
  imagesToRename: Map<string, string>,
  replaceComponentInstances: boolean,
  isPageRoot = false,
): TplNode | undefined => {
  const imageAssets = createImageAssets(uploadedImages, siteOps);
  const nodeAssets = createNodeAssets(nodeImages, siteOps);
  renameImageAssets(siteOps, imagesToRename, imageAssets);
  const maker = getNodeToTplNode(
    studioCtx,
    site,
    vtm,
    imageAssets,
    nodeAssets,
    replaceComponentInstances,
    isPageRoot,
  );
  const nodeToTpl = new Map(
    withoutNilTuples(nodes.map((node) => tuple(node, maker(node)))),
  );
  const wrapped = wrapTplNodes(nodeToTpl, vtm);
  if (wrapped) {
    ensureUniqueNames(wrapped);
  }
  return wrapped;
};

function ensureUniqueNames(node: TplNode) {
  const seenNormalized = new Set<string>();
  const nextSuffixCache = new Map<string, number>();
  for (const descendant of flattenTpls(node)) {
    if (isTplNamable(descendant) && descendant.name) {
      let name = descendant.name;
      if (seenNormalized.has(toVarName(name))) {
        name = uniqueNameFromSet(seenNormalized, name, {
          normalize: toVarName,
          nextSuffixCache,
        });
        descendant.name = name;
      }
      seenNormalized.add(toVarName(name));
    }
  }
}

export const denormalizeFigmaData = (
  data: FigmaData,
): { nodes: Array<SceneNode>; imagesToRename: Map<string, string> } => {
  const imagesToRename: Map<string, string> = new Map();
  const denormalize = (
    object: any,
    parent: { [key: string]: Serializable } | null = null,
  ) => {
    if (Array.isArray(object)) {
      return object.map((obj) => denormalize(obj, parent));
    } else if (typeof object === "object") {
      const denormalized: { [key: string]: Serializable } = { parent };
      Object.entries(object).forEach(
        ([key, value]) =>
          (denormalized[data.k[parseInt(key, 36)]] = denormalize(
            value,
            denormalized,
          )),
      );
      if (typeof denormalized.imageHash === "string") {
        // Set the imageAsset's name to the first named using node.
        const par = denormalized["parent"];
        if (
          !imagesToRename.has(denormalized.imageHash) &&
          par &&
          isString(par["name"])
        ) {
          imagesToRename.set(denormalized.imageHash, par["name"]);
        }
      }
      if (typeof denormalized.svgHash === "string") {
        denormalized.svgData = data.v[denormalized.svgHash as string];
      }
      const children = (denormalized.children || []) as any as Array<SceneNode>;
      for (let i = 0; i < children.length; i++) {
        const c = children[i];
        const { layoutParent, indexOfSibling } = getLayoutParent(children[i]);
        if (indexOfSibling !== -1) {
          c.x -= (layoutParent as SceneNode).x;
          c.y -= (layoutParent as SceneNode).y;
        }
      }
      return denormalized;
    } else if (typeof object === "string") {
      return data.s[parseInt(object, 36)];
    } else {
      return object;
    }
  };
  return {
    nodes: (denormalize(data.n) as Array<SceneNode>).reverse(),
    imagesToRename,
  };
};

/**
 * Parses numeric `viewBox` coordinates from an SVG string when present.
 */
function parseSvgViewBox(svgData?: string) {
  if (!svgData) {
    return undefined;
  }
  const match = svgData.match(/viewBox\s*=\s*["']([^"']+)["']/i);
  if (!match) {
    return undefined;
  }
  const parts = match[1].trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    return undefined;
  }
  return {
    minX: parts[0],
    minY: parts[1],
    width: parts[2],
    height: parts[3],
  };
}

/**
 * Returns whether the transform has any effect, ignoring translations.
 */
function isIdentityTransform({ a, b, c, d }: Matrix) {
  return a === 1 && b === 0 && c === 0 && d === 1;
}

function singleOpaqueSolidColor(node: SceneNode): string | undefined {
  if (
    !(
      node.type === "FRAME" ||
      node.type === "COMPONENT" ||
      node.type === "COMPONENT_SET" ||
      node.type === "INSTANCE" ||
      node.type === "RECTANGLE"
    ) ||
    node.visible === false ||
    ("isMask" in node && node.isMask) ||
    "svgData" in node ||
    (node.opacity ?? 1) !== 1 ||
    ("blendMode" in node &&
      node.blendMode !== "PASS_THROUGH" &&
      node.blendMode !== "NORMAL") ||
    !isIdentityTransform(transformToMatrix(node.relativeTransform))
  ) {
    return undefined;
  }
  if (
    ("strokes" in node &&
      node.strokes?.some((stroke) => stroke.visible !== false)) ||
    ("effects" in node &&
      node.effects?.some((effect) => effect.visible !== false))
  ) {
    return undefined;
  }
  if ("cornerRadius" in node && (node.cornerRadius ?? 0) > 0) {
    return undefined;
  }
  if (
    "topLeftRadius" in node &&
    ((node.topLeftRadius ?? 0) > 0 ||
      (node.topRightRadius ?? 0) > 0 ||
      (node.bottomLeftRadius ?? 0) > 0 ||
      (node.bottomRightRadius ?? 0) > 0)
  ) {
    return undefined;
  }
  if (!("fills" in node) || !Array.isArray(node.fills)) {
    return undefined;
  }
  const visibleFills = node.fills.filter((fill) => fill.visible !== false);
  const topFill = visibleFills[visibleFills.length - 1];
  if (
    !topFill ||
    topFill.type !== "SOLID" ||
    (topFill.opacity ?? 1) !== 1 ||
    ("a" in topFill.color && (topFill.color.a ?? 1) !== 1)
  ) {
    return undefined;
  }
  return rgbToString(topFill.color, 1);
}

/**
 * Prevent Chromium fractional-scale anti-aliasing seams between vertically
 * abutting layers whose adjacent edges share the exact same opaque solid color
 * over a contrasting container fill.
 */
function fixAbuttingEdgeSeams(
  parent: SceneNode,
  children: ReadonlyArray<SceneNode>,
  tplChildren: ReadonlyArray<TplNode | undefined>,
  vtm: VariantTplMgr,
) {
  if ("layoutMode" in parent && parent.layoutMode !== "NONE") {
    return;
  }
  const parentColor = singleOpaqueSolidColor(parent);
  for (let i = 0; i < children.length; i++) {
    const a = children[i];
    const tplA = tplChildren[i];
    if (
      !tplA ||
      !isTplTag(tplA) ||
      getLayoutParent(a).indexOfSibling !== -1
    ) {
      continue;
    }
    const colorA = singleOpaqueSolidColor(a);
    if (!colorA || colorA === parentColor) {
      continue;
    }
    for (let j = i + 1; j < children.length; j++) {
      const b = children[j];
      const tplB = tplChildren[j];
      if (
        !tplB ||
        !isTplTag(tplB) ||
        getLayoutParent(b).indexOfSibling !== -1
      ) {
        continue;
      }
      if (
        Math.abs(a.x - b.x) >= 0.01 ||
        Math.abs(a.width - b.width) >= 0.01 ||
        Math.abs(a.y + a.height - b.y) >= 0.01
      ) {
        continue;
      }
      const blockedByIntermediate = children
        .slice(i + 1, j)
        .some(
          (mid) =>
            mid.visible !== false &&
            !("isMask" in mid && mid.isMask) &&
            mid.x < b.x + b.width - 0.01 &&
            mid.x + mid.width > b.x + 0.01 &&
            mid.y < b.y + 1 &&
            mid.y + mid.height > b.y + 0.01,
        );
      if (blockedByIntermediate) {
        continue;
      }

      const colorB = singleOpaqueSolidColor(b);
      let seamMatched = colorB === colorA;
      let clearRedundantBg = false;
      if (
        !seamMatched &&
        parentColor &&
        colorB === parentColor &&
        b.x >= -0.01 &&
        b.y >= -0.01 &&
        b.x + b.width <= parent.width + 0.01 &&
        b.y + b.height <= parent.height + 0.01 &&
        "children" in b
      ) {
        const bTop = (b.children || []).find(
          (child) =>
            Math.abs(child.x) < 0.01 &&
            Math.abs(child.y) < 0.01 &&
            Math.abs(child.width - b.width) < 0.01 &&
            child.height >= 1 &&
            singleOpaqueSolidColor(child) === colorA,
        );
        if (bTop) {
          seamMatched = true;
          clearRedundantBg = true;
        }
      }
      if (!seamMatched) {
        continue;
      }

      if (clearRedundantBg) {
        RSH(vtm.ensureBaseVariantSetting(tplB).rs, tplB).clear("background");
      }
      const rshA = RSH(vtm.ensureBaseVariantSetting(tplA).rs, tplA);
      const existingShadow = rshA.getRaw("box-shadow");
      const bridge = `0px 1px 0px 0px ${colorA}`;
      rshA.set(
        "box-shadow",
        existingShadow ? `${existingShadow}, ${bridge}` : bridge,
      );
      break;
    }
  }
}

const getNodeToTplNode = (
  studioCtx: StudioCtx,
  site: Site,
  vtm: VariantTplMgr,
  imageAssets: Map<string, ImageAsset>,
  nodeAssets: Map<SceneNode, { asset: ImageAsset; iconColor?: string }>,
  replaceComponentInstances: boolean,
  isPageRoot = false,
) => {
  // Page roots use height: stretch (auto in canvas/page wrappers), so
  // percentage or bottom-anchored vertical constraints on direct children
  // would collapse to 0px in CSS.
  const normalizePageRootChildStyle = (
    node: SceneNode,
    flattened: Record<string, any>,
  ) => {
    if (
      isPageRoot &&
      node.parent &&
      !node.parent.parent &&
      flattened.position === "absolute"
    ) {
      if (
        (typeof flattened.top === "string" && flattened.top.endsWith("%")) ||
        flattened.bottom !== undefined
      ) {
        flattened.top = `${Math.round(node.y)}px`;
        delete flattened.bottom;
      }
      if (
        (typeof flattened.height === "string" &&
          flattened.height.endsWith("%")) ||
        flattened.height === undefined
      ) {
        flattened.height = `${Math.ceil(node.height)}px`;
      }
    }
    return flattened;
  };

  const setNodeStyle = (
    node: SceneNode,
    tpl: TplTag | TplComponent,
    styles: Array<Style>,
  ) => {
    const vs = vtm.ensureBaseVariantSetting(tpl);
    RSH(vs.rs, tpl).merge(
      normalizePageRootChildStyle(node, flattenStyles(styles)),
    );
    if (!node.visible) {
      vs.dataCond = codeLit(false);
    }
  };

  function setMaskForTag(node: SceneNode, tag: TplTag) {
    // If the node has a direct mask children, add it via css masks.
    const firstMaskNode =
      "children" in node
        ? ensure(node.children, "checked before").find(
            (child) => "isMask" in child && child.isMask,
          )
        : undefined;
    const asset = firstMaskNode ? nodeAssets.get(firstMaskNode) : undefined;

    if (asset) {
      setNodeStyle(node, tag, [
        {
          "-webkit-mask-image": mkImageAssetRef(asset.asset),
          "-webkit-mask-size": `${asset.asset.width}px ${asset.asset.height}px`,
          "-webkit-mask-repeat": "no-repeat",
        } as any,
      ]);
    }
  }

  const adjustedChildren = (
    children: ReadonlyArray<SceneNode>,
    isAutoLayoutParent = false,
    parentNode?: SceneNode,
  ) => {
    const tplChildren = children.map(nodeToTplNode);
    if (parentNode) {
      fixAbuttingEdgeSeams(parentNode, children, tplChildren, vtm);
    }

    const newChildren: Array<TplNode> = [];
    for (let i = 0; i < children.length; i++) {
      const tpl = tplChildren[i];
      if (!tpl) {
        continue;
      }
      const node = children[i];
      // Unlike in CSS, transforms in Figma actually affect layout. So whenever
      // we encounter a node that has been transformed (and it's within an
      // auto-layout), we wrap it in a div that is simply a fixed-size free
      // container (basically the bounding box).
      let adjustedTpl = tpl;
      if (
        isAutoLayoutParent &&
        node.layoutPositioning !== "ABSOLUTE" &&
        !isIdentityTransform(transformToMatrix(node.relativeTransform))
      ) {
        adjustedTpl = wrapInBox(vtm, [tuple(node, tpl)]);
      }
      const { indexOfSibling } = getLayoutParent(node);
      if (indexOfSibling !== -1) {
        const tplParent = ensureKnownTplTag(tplChildren[indexOfSibling]);
        tplParent.children.push(tpl);
        tpl.parent = tplParent;
      } else {
        newChildren.push(adjustedTpl);
      }
    }

    return newChildren;
  };

  function convertToAsset(node: SceneNode) {
    const asset = nodeAssets.get(node);

    // An invisible node. Just discard it.
    if (!asset) {
      return undefined;
    }

    const tag = vtm.mkTplImage({
      asset: asset.asset,
      type: ImageAssetType.Icon,
      iconColor: asset.iconColor,
    });

    // Fills should be inside the SVG.
    if ("fills" in node) {
      node.fills = [];
    }

    // Instead of using DefaultShapeMixin, just use the mixins which
    // aren't encoded in the SVG itself
    const style =
      node.type === "BOOLEAN_OPERATION"
        ? flattenStyles(
            styleForBlendMixin(node),
            styleForLayoutMixinAndConstraintMixin(node),
          )
        : styleForDefaultFrameMixin(node, new Map([]));

    const viewBox =
      "svgData" in node && typeof node.svgData === "string"
        ? parseSvgViewBox(node.svgData)
        : undefined;
    const viewBoxStyle: Style = {};
    if (
      viewBox &&
      (Math.abs(viewBox.minX) > 1e-6 ||
        Math.abs(viewBox.minY) > 1e-6 ||
        viewBox.width > Math.max(1, node.width) + 1e-6 ||
        viewBox.height > Math.max(1, node.height) + 1e-6)
    ) {
      // Keep the node's layout box and geometry origin aligned when the SVG
      // viewBox expands to avoid clipping centered/outside strokes.
      const marginLeft = viewBox.minX;
      const marginTop = viewBox.minY;
      const marginRight = node.width - (viewBox.minX + viewBox.width);
      const marginBottom = node.height - (viewBox.minY + viewBox.height);
      if (Math.abs(marginLeft) > 1e-6) {
        viewBoxStyle.marginLeft = `${marginLeft}px`;
      }
      if (Math.abs(marginTop) > 1e-6) {
        viewBoxStyle.marginTop = `${marginTop}px`;
      }
      if (Math.abs(marginRight) > 1e-6) {
        viewBoxStyle.marginRight = `${marginRight}px`;
      }
      if (Math.abs(marginBottom) > 1e-6) {
        viewBoxStyle.marginBottom = `${marginBottom}px`;
      }
      if (viewBox.width > node.width + 1e-6) {
        viewBoxStyle.maxWidth = "none";
      }
      if (
        style.transform &&
        (Math.abs(marginLeft) > 1e-6 || Math.abs(marginTop) > 1e-6)
      ) {
        viewBoxStyle.transformOrigin = `${-marginLeft}px ${-marginTop}px`;
      }
    }

    // Set the size to the node as the size of the image
    setNodeStyle(node, tag, [
      style,
      viewBoxStyle,
      { width: `${asset.asset.width}px`, height: `${asset.asset.height}px` },
    ]);
    return tag;
  }

  const allComponents = [
    ...site.components,
    ...site.projectDependencies.flatMap((dep) => dep.site.components),
  ].filter(
    (comp) => isReusableComponent(comp) && !isContextCodeComponent(comp),
  );

  const nodeToTplNode = (
    node: SceneNode,
  ): TplTag | TplComponent | undefined => {
    if ("isMask" in node && node.isMask) {
      return undefined; // Masks will be handled by the parent.
    }
    if (
      node.type == "INSTANCE" &&
      replaceComponentInstances &&
      node.mainComponent
    ) {
      const component = findMappedComponent(node, allComponents);
      if (component) {
        const propsArgs = fromFigmaComponentToTplProps(
          studioCtx,
          component,
          node,
        );

        const slotsArgs = Object.entries(
          getAllSlotsInNode(node, nodeToTplNode, {
            includeRoot: false,
          }),
        ).filter(([key]) => {
          const param = component.params.find((p) => p.variable.name === key);
          return !!param && param.type.name === "renderable";
        });

        const args = Object.fromEntries([...propsArgs, ...slotsArgs]);
        const tplComponent = mkTplComponentX({
          component,
          baseVariant: vtm.getBaseVariantForNewNode(),
          args,
          name: node.name,
        });
        setNodeStyle(node, tplComponent, [
          filterValidCodeComponentStyles(
            styleForLayoutMixinAndConstraintMixin(node),
          ),
        ]);
        return tplComponent;
      }
    }
    if ("svgData" in node) {
      return convertToAsset(node);
    }
    switch (node.type) {
      case "BOOLEAN_OPERATION":
      case "LINE":
      case "POLYGON":
      case "STAR":
      case "ELLIPSE":
      case "VECTOR": {
        return convertToAsset(node);
      }
      case "INSTANCE":
      case "FRAME":
      case "COMPONENT":
      case "COMPONENT_SET": {
        const tag = mkTplTagX(
          "div",
          { name: node.name },
          adjustedChildren(
            node.children || [],
            node.layoutMode !== "NONE",
            node,
          ),
        );
        setNodeStyle(node, tag, [styleForDefaultFrameMixin(node, imageAssets)]);
        setMaskForTag(node, tag);
        return tag;
      }
      case "GROUP": {
        const tag = mkTplTagX(
          "div",
          { name: node.name },
          adjustedChildren(node.children || []),
        );
        setNodeStyle(node, tag, [
          styleForBlendMixin(node),
          styleForLayoutMixin(node),
        ]);
        setMaskForTag(node, tag);
        return tag;
      }
      case "RECTANGLE": {
        const tag = mkTplTagX("div", { name: node.name });
        setNodeStyle(node, tag, [
          styleForDefaultShapeMixin(node, imageAssets),
          styleForLayoutMixinAndConstraintMixin(node),
          styleForCornerMixin(node),
          styleForRectangleCornerMixin(node),
        ]);
        return tag;
      }
      case "TEXT": {
        // Text node names are never truncated, only consecutive whitespaces are
        // replaced with a single space (exactly the behavior of crunch()).
        // (Determined experimentally.)

        // Note: although .characters should never be undefined, we've seen it
        // in the wild, such as with
        // https://app.clubhouse.io/plasmic/story/9747/figma-import-text-nodes-might-not-have-name-or-characters.
        // So we err on the safe side and use an empty string. (In that design,
        // I would expect that text node to be empty.)
        const chars = node.characters ?? "";

        const isAutoNamed = crunch(node.name) === crunch(chars);
        const textTag = mkTplTagX("div", {
          name: isAutoNamed ? undefined : node.name,
          type: TplTagType.Text,
        });
        const variantSetting = vtm.ensureBaseVariantSetting(textTag);
        const markers = (node.styleRuns ?? []).flatMap((run) => {
          const runCss = styleForTextRun(run.style);
          if (Object.keys(runCss).length === 0) {
            return [];
          }
          const rs = mkRuleSet({});
          RSH(rs, textTag).merge(runCss);
          return [
            new StyleMarker({
              position: run.start,
              length: run.length,
              rs,
            }),
          ];
        });
        variantSetting.text = new RawText({
          text: chars,
          markers,
        });

        const styleForText = styleForTextNode(node);

        const styles = normalizePageRootChildStyle(
          node,
          flattenStyles(
            styleForDefaultShapeMixin(node, imageAssets),
            styleForLayoutMixinAndConstraintMixin(node),
            styleForText,
          ),
        );

        if (!styleForText || styleForText["color"] !== "transparent") {
          delete styles["background"];
        }

        // Separate off the layout related styles in case we need to add a
        // wrapper to this
        const {
          alignSelf,
          position,
          top,
          left,
          bottom,
          right,
          width,
          height,
          minWidth,
          minHeight,
          maxWidth,
          maxHeight,
          transform,
          transformOrigin,
          flexShrink,
          ...textStyle
        } = styles;

        const layoutStyle = Object.fromEntries(
          Object.entries({
            alignSelf,
            position,
            top,
            left,
            bottom,
            right,
            width,
            height,
            minWidth,
            minHeight,
            maxWidth,
            maxHeight,
            transform,
            transformOrigin,
            flexShrink,
          }).filter(([_, value]) => typeof value !== "undefined"),
        );

        // Only set the text styles for now
        RSH(variantSetting.rs, textTag).merge(textStyle);

        // If the text isn't a fixed size, or the alignment is set to top we
        // don't need to wrap it, that's how it already behaves
        if (
          node.textAutoResize !== "NONE" ||
          node.textAlignVertical === "TOP"
        ) {
          RSH(variantSetting.rs, textTag).merge(layoutStyle);
          if (!node.visible) {
            variantSetting.dataCond = codeLit(false);
          }
          return textTag;
        } else {
          const wrapperTag = mkTplTagX("div", { name: node.name }, [textTag]);
          const wrapperVs = vtm.ensureBaseVariantSetting(wrapperTag);
          RSH(wrapperVs.rs, wrapperTag).merge({
            ...layoutStyle,
            display: "flex",
            flexDirection: "column",
            justifyContent:
              node.textAlignVertical === "BOTTOM" ? "flex-end" : "center",
          });
          if (!node.visible) {
            wrapperVs.dataCond = codeLit(false);
          }
          return wrapperTag;
        }
      }
      default:
        return;
    }
  };

  return nodeToTplNode;
};
