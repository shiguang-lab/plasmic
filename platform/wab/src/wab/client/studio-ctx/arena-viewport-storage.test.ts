import { arenaViewportsKey } from "@/wab/client/LocalStorageKey";
import {
  readArenaViewport,
  writeArenaViewport,
} from "@/wab/client/studio-ctx/arena-viewport-storage";
import type { ProjectId } from "@/wab/shared/ApiSchema";
import { mkArenaFrame, mkMixedArena } from "@/wab/shared/Arenas";
import { ComponentType, mkComponent } from "@/wab/shared/core/components";
import { createSite } from "@/wab/shared/core/sites";
import { mkTplTag } from "@/wab/shared/core/tpls";
import { Pt } from "@/wab/shared/geom";

const PROJECT_ID = "arena-viewport-test" as ProjectId;

afterEach(() => {
  window.localStorage.removeItem(arenaViewportsKey(PROJECT_ID));
  vi.unstubAllGlobals();
});

it("persists and restores per-arena viewports in Desktop mode, isolated by branch", () => {
  vi.stubGlobal("navigator", { userAgent: "PlasmicDesktop/darwin" });
  const site = createSite();
  const component = mkComponent({
    name: "Page",
    type: ComponentType.Page,
    tplTree: mkTplTag("div"),
  });
  const frameA = mkArenaFrame({
    site,
    component,
    name: "A",
    width: 1440,
    height: 900,
  });
  const frameB = mkArenaFrame({
    site,
    component,
    name: "B",
    width: 1440,
    height: 900,
  });
  const arenaA = mkMixedArena("Alpha", [frameA]);
  const arenaB = mkMixedArena("Beta", [frameB]);

  writeArenaViewport(
    PROJECT_ID,
    null,
    arenaA,
    {
      focusedArenaFrame: frameA,
      scale: 0.25,
      scroll: new Pt(100, 200),
      canvasPadding: new Pt(1000, 800),
    },
    10,
  );
  writeArenaViewport(
    PROJECT_ID,
    "feature-1",
    arenaA,
    {
      focusedArenaFrame: frameA,
      scale: 0.5,
      scroll: new Pt(300, 400),
      canvasPadding: new Pt(900, 700),
    },
    20,
  );
  writeArenaViewport(
    PROJECT_ID,
    null,
    arenaB,
    {
      focusedArenaFrame: frameB,
      scale: 0.13,
      scroll: new Pt(420, 350),
      canvasPadding: new Pt(1520, 950),
    },
    30,
  );

  expect(readArenaViewport(PROJECT_ID, null, arenaA)).toEqual({
    focusedArenaFrame: frameA,
    scale: 0.25,
    scroll: new Pt(100, 200),
    canvasPadding: new Pt(1000, 800),
  });
  expect(readArenaViewport(PROJECT_ID, "feature-1", arenaA)).toEqual({
    focusedArenaFrame: frameA,
    scale: 0.5,
    scroll: new Pt(300, 400),
    canvasPadding: new Pt(900, 700),
  });
  expect(readArenaViewport(PROJECT_ID, null, arenaB)).toEqual({
    focusedArenaFrame: frameB,
    scale: 0.13,
    scroll: new Pt(420, 350),
    canvasPadding: new Pt(1520, 950),
  });
});

it("ignores non-desktop sessions and invalid stored entries", () => {
  const site = createSite();
  const arena = mkMixedArena("Alpha");

  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0" });
  writeArenaViewport(PROJECT_ID, null, arena, {
    scale: 0.5,
    scroll: new Pt(1, 2),
    canvasPadding: new Pt(3, 4),
  });
  expect(window.localStorage.getItem(arenaViewportsKey(PROJECT_ID))).toBeNull();
  expect(readArenaViewport(PROJECT_ID, null, arena)).toBeUndefined();

  vi.stubGlobal("navigator", { userAgent: "PlasmicDesktop/darwin" });
  window.localStorage.setItem(
    arenaViewportsKey(PROJECT_ID),
    JSON.stringify({ "main:custom:Alpha": { scale: -1, scroll: { x: 0, y: 0 }, canvasPadding: { x: 0, y: 0 } } }),
  );
  expect(readArenaViewport(PROJECT_ID, null, arena)).toBeUndefined();
});
