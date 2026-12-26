import {
  detachSourceFrameRefs,
  getFrameHeight,
  getFrameWidth,
  updateAutoDerivedFrameHeight,
} from "@/wab/shared/Arenas";
import { syncPageArenaFrameSize } from "@/wab/shared/page-arenas";
import { TplMgr } from "@/wab/shared/TplMgr";
import { Bundler } from "@/wab/shared/bundler";
import { ComponentType } from "@/wab/shared/core/components";
import { createSite } from "@/wab/shared/core/sites";
import { Pt } from "@/wab/shared/geom";
import { isKnownSite } from "@/wab/shared/model/classes";
import { ensurePageOverviewArena } from "@/wab/shared/page-overview";

it("shares four real pages, preserves moved frames, and persists references without duplicating page content", () => {
  const site = createSite();
  const tplMgr = new TplMgr({ site });
  const pages = Array.from({ length: 4 }, (_, index) =>
    tplMgr.addComponent({ name: `Page${index + 1}`, type: ComponentType.Page }),
  );
  const arena = ensurePageOverviewArena(tplMgr);
  expect(arena.children).toHaveLength(4);
  expect(arena.children.map((frame) => frame.container.component)).toEqual(
    pages,
  );
  arena.children[0].left = 200;
  arena.children[0].top = 120;
  const positions = arena.children.map(
    (frame) => new Pt(frame.left ?? 0, frame.top ?? 0),
  );
  const nextPage = tplMgr.addComponent({
    name: "Page5",
    type: ComponentType.Page,
  });
  expect(ensurePageOverviewArena(tplMgr)).toBe(arena);
  expect(arena.children).toHaveLength(5);
  expect(
    arena.children
      .slice(0, 4)
      .map((frame) => new Pt(frame.left ?? 0, frame.top ?? 0)),
  ).toEqual(positions);
  expect(arena.children[4].container.component).toBe(nextPage);
  const saved = new Bundler().bundle(site, "overview-site", "test-version");
  const reopened = new Bundler().unbundle(saved, "overview-site");
  expect(isKnownSite(reopened)).toBe(true);
  if (!isKnownSite(reopened)) {
    throw new Error("Expected a saved Site");
  }
  const reopenedArena = reopened.arenas.find(
    (item) => item.name === arena.name,
  );
  expect(
    reopenedArena?.children.map((frame) => frame.container.component),
  ).toEqual(
    reopened.components.filter(
      (component) => component.type === ComponentType.Page,
    ),
  );
  expect(
    reopenedArena?.children
      .slice(0, 4)
      .map((frame) => new Pt(frame.left ?? 0, frame.top ?? 0)),
  ).toEqual(positions);
  expect(
    reopened.components.filter(
      (component) => component.type === ComponentType.Page,
    ),
  ).toHaveLength(5);
});

it("links business groups and overview to distinct PageArena viewport frames and detaches cleanly on removal", () => {
  const site = createSite();
  const tplMgr = new TplMgr({ site });
  const page = tplMgr.addComponent({ name: "Landing", type: ComponentType.Page });
  const pageArena = site.pageArenas.find((arena) => arena.component === page)!;
  const desktopFrame = pageArena.matrix.rows[0].cols[0].frame;
  const mobileFrame = pageArena.matrix.rows[0].cols[1].frame;
  desktopFrame.width = 1440;
  desktopFrame.height = 900;
  desktopFrame.widthMode = "fixed";
  desktopFrame.heightMode = "hug";
  mobileFrame.width = 390;
  mobileFrame.height = 844;
  mobileFrame.widthMode = "fixed";
  mobileFrame.heightMode = "fixed";

  const desktopGroup = tplMgr.addArena("Desktop flow");
  const mobileGroup = tplMgr.addArena("Mobile flow");
  const groupDesktop = tplMgr.addNewMixedArenaFrame(desktopGroup, "Landing Desktop", page, {
    width: 1440,
    height: 900,
    sourceFrame: desktopFrame,
    insertPt: new Pt(0, 0),
  });
  const groupMobile = tplMgr.addNewMixedArenaFrame(mobileGroup, "Landing Mobile", page, {
    width: 390,
    height: 844,
    sourceFrame: mobileFrame,
    insertPt: new Pt(0, 0),
  });
  const overview = ensurePageOverviewArena(tplMgr);
  const overviewFrame = overview.children[0];
  expect(overviewFrame.sourceFrame).toBe(desktopFrame);

  // Updating the canonical desktop frame updates groupDesktop and overviewFrame, never mobile.
  desktopFrame.width = 1600;
  updateAutoDerivedFrameHeight(desktopFrame, 2100);
  expect(getFrameWidth(groupDesktop)).toBe(1600);
  expect(getFrameWidth(overviewFrame)).toBe(1600);
  expect(getFrameHeight(groupDesktop)).toBe(2100);
  expect(getFrameHeight(overviewFrame)).toBe(2100);
  expect(getFrameWidth(groupMobile)).toBe(390);
  expect(getFrameHeight(groupMobile)).toBe(844);

  // Deleting a canonical frame materializes its size/mode and clears sourceFrame.
  detachSourceFrameRefs(site, [desktopFrame]);
  expect(groupDesktop.sourceFrame).toBeNull();
  expect(overviewFrame.sourceFrame).toBeNull();
  expect([groupDesktop.width, groupDesktop.height, groupDesktop.heightMode]).toEqual([1600, 900, "hug"]);
  expect([overviewFrame.width, overviewFrame.height, overviewFrame.heightMode]).toEqual([1600, 900, "hug"]);
});

it("keeps fixed and hug page sizes isolated across pages and lays out overview using real page sizes", () => {
  const site = createSite();
  const tplMgr = new TplMgr({ site });
  const cover = tplMgr.addComponent({ name: "Cover", type: ComponentType.Page });
  const board = tplMgr.addComponent({ name: "Board", type: ComponentType.Page });
  const coverArena = site.pageArenas.find((arena) => arena.component === cover)!;
  const boardArena = site.pageArenas.find((arena) => arena.component === board)!;
  const coverFrame = coverArena.matrix.rows[0].cols[0].frame;
  const boardFrame = boardArena.matrix.rows[0].cols[0].frame;
  coverFrame.width = 802;
  coverFrame.height = 490;
  coverFrame.widthMode = null;
  coverFrame.heightMode = null;
  boardFrame.width = 11565;
  boardFrame.height = 6480;
  boardFrame.widthMode = "hug";
  boardFrame.heightMode = "hug";

  syncPageArenaFrameSize(site, boardArena, boardFrame);
  expect([coverFrame.width, coverFrame.height]).toEqual([802, 490]);

  const overview = ensurePageOverviewArena(tplMgr);
  expect(overview.children.map((frame) => [frame.left, frame.top, getFrameWidth(frame), getFrameHeight(frame)])).toEqual([
    [0, 0, 802, 490],
    [1042, 0, 11565, 6480],
  ]);
});
