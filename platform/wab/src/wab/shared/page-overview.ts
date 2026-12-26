import {
  findMatchingPageArenaFrame,
  FrameViewMode,
  getArenaFrames,
  getFrameHeight,
  getFrameSizeOwner,
  getFrameWidth,
} from "@/wab/shared/Arenas";
import { TplMgr } from "@/wab/shared/TplMgr";
import { DEFAULT_MARGIN_FOR_NEW_FRAMES } from "@/wab/shared/canvas-constants";
import { isPageComponent } from "@/wab/shared/core/components";
import { getDedicatedArena } from "@/wab/shared/core/sites";
import { Pt } from "@/wab/shared/geom";
import { ArenaFrame, Component, Site } from "@/wab/shared/model/classes";

export const PAGE_OVERVIEW_ARENA_NAME = "Pages overview";

/** Locate only the dedicated overview arena; never hijack business artboard groups. */
export function findPageOverviewArena(site: Site) {
  return site.arenas.find((arena) => arena.name === PAGE_OVERVIEW_ARENA_NAME);
}

function getPreferredSourceFrame(site: Site, page: Component): ArenaFrame | undefined {
  const groupFrames = site.arenas
    .filter((arena) => arena.name !== PAGE_OVERVIEW_ARENA_NAME)
    .flatMap((arena) =>
      arena.children.filter((frame) => frame.container.component === page),
    );
  const hugFrame = groupFrames.find(
    (frame) => {
      const owner = getFrameSizeOwner(frame);
      return owner.widthMode === "hug" || owner.heightMode === "hug";
    },
  );
  if (hugFrame) {
    return getFrameSizeOwner(hugFrame);
  }
  if (groupFrames.length > 0) {
    const widest = groupFrames.reduce((best, cur) =>
      getFrameWidth(cur) > getFrameWidth(best) ? cur : best,
    );
    return getFrameSizeOwner(widest);
  }
  return (
    findMatchingPageArenaFrame(site, page) ??
    getArenaFrames(getDedicatedArena(site, page))[0]
  );
}

/**
 * Adds frame references to the dedicated Pages overview arena linked via
 * sourceFrame to the exact viewport/variant frame used by the page or group.
 */
export function ensurePageOverviewArena(tplMgr: TplMgr) {
  const site = tplMgr.site();
  const existing = findPageOverviewArena(site);
  const arena = existing ?? tplMgr.addArena(PAGE_OVERVIEW_ARENA_NAME);
  const pages = site.components.filter(isPageComponent);
  const sources = pages.map((page) => getPreferredSourceFrame(site, page));
  const columnWidth =
    Math.max(1440, ...sources.map((frame) => (frame ? getFrameWidth(frame) : 1440))) +
    DEFAULT_MARGIN_FOR_NEW_FRAMES;
  const rowHeight =
    Math.max(900, ...sources.map((frame) => (frame ? getFrameHeight(frame) : 900))) +
    DEFAULT_MARGIN_FOR_NEW_FRAMES;
  const hasExistingFrames = !!existing && existing.children.length > 0;
  const startX = hasExistingFrames
    ? Math.max(
        ...existing.children.map((frame) => (frame.left ?? 0) + getFrameWidth(frame)),
      ) + DEFAULT_MARGIN_FOR_NEW_FRAMES
    : 0;
  let added = 0;
  for (const [index, page] of pages.entries()) {
    const current = arena.children.find((frame) => frame.container.component === page);
    if (current) {
      continue;
    }
    const source = sources[index];
    const insertPt = hasExistingFrames
      ? new Pt(startX + added * columnWidth, 0)
      : new Pt((added % 2) * columnWidth, Math.floor(added / 2) * rowHeight);
    const frame = tplMgr.addNewMixedArenaFrame(arena, page.name, page, {
      width: source ? getFrameWidth(source) : 1440,
      height: source ? getFrameHeight(source) : 900,
      viewMode:
        source?.viewMode === "centered"
          ? FrameViewMode.Centered
          : FrameViewMode.Stretch,
      sourceFrame: source ?? null,
      insertPt,
    });
    frame.left = insertPt.x;
    frame.top = insertPt.y;
    added++;
  }
  return arena;
}
