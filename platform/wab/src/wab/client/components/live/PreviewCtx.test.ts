import { toOpaque } from "@/wab/commons/types";
import { fakeStudioCtx } from "@/wab/client/__testonly__/fake-init-ctx";
import { waitFor } from "@testing-library/react";
import {
  PreviewCtx,
  getUrlsForLiveMode,
} from "@/wab/client/components/live/PreviewCtx";
import { HostFrameCtx } from "@/wab/client/frame-ctx/host-frame-ctx";
import { getArenaFrames, isPageArena, mkArenaFrame } from "@/wab/shared/Arenas";
import { ensure } from "@/wab/shared/common";
import { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import { mkComponentVariantGroup, mkVariant } from "@/wab/shared/Variants";
import { ComponentType, mkComponent } from "@/wab/shared/core/components";
import { mkParam } from "@/wab/shared/core/lang";
import { mkTplTagX } from "@/wab/shared/core/tpls";
import type { ChangeSummary } from "@/wab/shared/model/model-change-util";
import { typeFactory } from "@/wab/shared/model/model-util";
import { createMemoryHistory, type To } from "history";

vi.mock("@/wab/client/components/canvas/studio-canvas-util", () => ({
  showCanvasPageNavigationNotification: vi.fn(),
}));

async function setup(hash = "") {
  const history = createMemoryHistory({
    initialEntries: [
      `/projects/project/preview${hash.replace(/^#/, "?")}#/groups`,
    ],
  });
  const { studioCtx: studio } = fakeStudioCtx({ siteInfo: { id: toOpaque("project") } });
  await waitFor(() => expect(studio.initialRouteReady).toBe(true));
  studio.appCtx.history = history;
  const ctx = new PreviewCtx({ history } as unknown as HostFrameCtx, studio);
  vi.spyOn(ctx, "getLocation").mockImplementation(async () => history.location);
  return { ctx, history };
}

test("ordinary preview defaults to desktop without carrying artboard dimensions", async () => {
  const { ctx, history } = await setup("#width=1440&height=848");
  await ctx.parseRoute();
  expect(ctx.viewport).toBe("desktop");
  await ctx.pushViewport({ viewport: "desktop", width: 1600, height: 872 });
  expect(history.location.search).toBe("");
  expect(history.location.hash).toBe("#/groups");
});

test.each([
  [393, 852, "fixed", "fixed", "custom", 393, 852],
  [390, 844, "fixed", "hug", "custom", 390, 844],
  [390, 3200, "fixed", "hug", "custom", 390, 844],
  [768, 1024, "fixed", "fixed", "custom", 768, 1024],
  [800, 600, "fixed", "fixed", "custom", 800, 600],
  [1280, 720, "fixed", "fixed", "custom", 1280, 720],
  [1440, 900, "fixed", "fixed", "custom", 1440, 900],
  [1440, 1024, "fixed", "fixed", "custom", 1440, 1024],
  [1546, 1449, "fixed", "fixed", "custom", 1546, 1449],
  [1920, 1080, "fixed", "fixed", "custom", 1920, 1080],
  [4067, 3520, "fixed", "fixed", "custom", 4067, 3520],
  [11565, 6480, "fixed", "fixed", "custom", 11565, 6480],
  [390, 844, "hug", "hug", "desktop", 390, 844],
  [390, 844, "hug", "fixed", "desktop", 390, 844],
] as const)("opening a page resolves viewport by artboard category (%i × %i, w:%s h:%s -> %s %i × %i)", async (width, height, widthMode, heightMode, expectedViewport, expectedWidth, expectedHeight) => {
  const { ctx, history } = await setup();
  const studio = ctx.studioCtx;
  try {
    history.replace("/projects/project");
    await studio.changeUnsafe(() => studio.addComponent("Mobile", { type: ComponentType.Page }));
    const frame = ensure(getArenaFrames(studio.currentArena)[0], "Mobile frame");
    const view = ensure(studio.tryGetViewCtxForFrame(frame), "Mobile view");
    await studio.changeUnsafe(() => {
      frame.width = width;
      frame.height = height;
      frame.widthMode = widthMode;
      frame.heightMode = heightMode;
    });
    vi.spyOn(studio, "getPreviewInitialViewCtx").mockResolvedValue(view);
    studio.appCtx.api.createPresentation = vi.fn().mockResolvedValue({ code: "0123456789" });
    // In-studio preview omits URL viewport overrides so switching pages follows each page.
    const liveLocation = await getUrlsForLiveMode(studio, false);
    const liveSearch = new URLSearchParams(liveLocation.search);
    expect(liveSearch.get("viewport")).toBeNull();
    history.replace(liveLocation);
    await ctx.parseRoute();
    expect(ctx.viewportPinned).toBe(false);
    expect(ctx.viewport).toBe(expectedViewport);
    if (expectedViewport === "custom") {
      expect([ctx.width, ctx.height]).toEqual([expectedWidth, expectedHeight]);
    }
    // Standalone presentation links encode explicit dimensions.
    const fullLocation = await getUrlsForLiveMode(studio, true);
    const fullSearch = new URLSearchParams(fullLocation.search);
    expect(fullSearch.get("viewport")).toBe(expectedViewport === "desktop" ? null : "custom");
    expect(fullSearch.get("width")).toBe(expectedViewport === "desktop" ? null : String(expectedWidth));
    expect(fullSearch.get("height")).toBe(expectedViewport === "desktop" ? null : String(expectedHeight));
    expect(frame.width).toBe(width);
    expect(frame.height).toBe(height);
  } finally { ctx.dispose(); studio.dispose(); }
});

test("switching pages follows each page's dimensions until the user pins a viewport, and followPageViewport restores following", async () => {
  const { ctx, history } = await setup();
  const studio = ctx.studioCtx;
  try {
    history.replace("/projects/project");
    const addPage = async (name: string, width: number, height: number) => {
      const page = await studio.changeUnsafe(() =>
        studio.tplMgr().addComponent({ name, type: ComponentType.Page }),
      );
      const arena = ensure(
        studio.site.pageArenas.find((a) => a.component === page),
        `${name} arena`,
      );
      const frame = ensure(getArenaFrames(arena)[0], `${name} frame`);
      await studio.changeUnsafe(() => {
        frame.width = width;
        frame.height = height;
        frame.widthMode = "fixed";
        frame.heightMode = "fixed";
      });
      return { page, frame };
    };
    await studio.changeUnsafe(() =>
      studio.addComponent("Board", { type: ComponentType.Page }),
    );
    const boardArena = ensure(studio.currentArena, "Board arena");
    const boardPage = ensure(
      isPageArena(boardArena) ? boardArena.component : undefined,
      "Board page",
    );
    const boardFrame = ensure(
      getArenaFrames(boardArena)[0],
      "Board frame",
    );
    await studio.changeUnsafe(() => {
      boardFrame.width = 4067;
      boardFrame.height = 3520;
      boardFrame.widthMode = "fixed";
      boardFrame.heightMode = "fixed";
    });
    const { page: phonePage } = await addPage("Phone", 390, 844);
    const { page: webPage } = await addPage("Web", 1440, 900);
    const boardView = ensure(
      studio.tryGetViewCtxForFrame(boardFrame),
      "Board view",
    );
    vi.spyOn(studio, "getPreviewInitialViewCtx").mockResolvedValue(boardView);
    await ctx.toggleLiveMode();
    expect([ctx.viewportPinned, ctx.viewport, ctx.width, ctx.height]).toEqual([
      false,
      "custom",
      4067,
      3520,
    ]);

    await ctx.pushComponent(phonePage);
    expect([ctx.viewportPinned, ctx.viewport, ctx.width, ctx.height]).toEqual([
      false,
      "custom",
      390,
      844,
    ]);

    await ctx.pushComponent(webPage);
    expect([ctx.viewportPinned, ctx.viewport, ctx.width, ctx.height]).toEqual([
      false,
      "custom",
      1440,
      900,
    ]);

    await ctx.goBack();
    expect([ctx.viewportPinned, ctx.viewport, ctx.width, ctx.height]).toEqual([
      false,
      "custom",
      390,
      844,
    ]);

    // Pinning Responsive window keeps it across page switches.
    await ctx.pushViewport({ viewport: "desktop", width: 1440, height: 900 });
    expect([ctx.viewportPinned, ctx.viewport]).toEqual([true, "desktop"]);
    await ctx.pushComponent(phonePage);
    expect([ctx.viewportPinned, ctx.viewport]).toEqual([true, "desktop"]);

    // Returning to Follow page restores the current page's natural size.
    await ctx.followPageViewport();
    expect([ctx.viewportPinned, ctx.viewport, ctx.width, ctx.height]).toEqual([
      false,
      "custom",
      390,
      844,
    ]);

    await ctx.pushComponent(boardPage);
    expect([ctx.viewportPinned, ctx.viewport, ctx.width, ctx.height]).toEqual([
      false,
      "custom",
      4067,
      3520,
    ]);
  } finally {
    ctx.dispose();
    studio.dispose();
  }
});

test("switching pages prefers mixed canvas artboard dimensions over stale pageArena frames", async () => {
  const { ctx, history } = await setup();
  const studio = ctx.studioCtx;
  try {
    history.replace("/projects/project");
    const { page: overviewPage, frame: overviewPageFrame } = await (async () => {
      const page = await studio.changeUnsafe(() =>
        studio.tplMgr().addComponent({ name: "Overview", type: ComponentType.Page }),
      );
      const arena = ensure(
        studio.site.pageArenas.find((a) => a.component === page),
        "Overview pageArena",
      );
      return { page, frame: ensure(getArenaFrames(arena)[0], "Overview frame") };
    })();
    const { page: componentsPage, frame: componentsPageFrame } = await (async () => {
      const page = await studio.changeUnsafe(() =>
        studio.tplMgr().addComponent({ name: "Components", type: ComponentType.Page }),
      );
      const arena = ensure(
        studio.site.pageArenas.find((a) => a.component === page),
        "Components pageArena",
      );
      return { page, frame: ensure(getArenaFrames(arena)[0], "Components frame") };
    })();
    const { page: reviewPage, frame: reviewPageFrame } = await (async () => {
      const page = await studio.changeUnsafe(() =>
        studio.tplMgr().addComponent({ name: "Review", type: ComponentType.Page }),
      );
      const arena = ensure(
        studio.site.pageArenas.find((a) => a.component === page),
        "Review pageArena",
      );
      return { page, frame: ensure(getArenaFrames(arena)[0], "Review frame") };
    })();
    // Simulate stale 4067×3520 defaults inside hidden dedicated pageArenas.
    await studio.changeUnsafe(() => {
      for (const frame of [overviewPageFrame, componentsPageFrame, reviewPageFrame]) {
        frame.width = 4067;
        frame.height = 3520;
        frame.widthMode = "fixed";
        frame.heightMode = "fixed";
      }
      const mixed = studio.tplMgr().addArena("Design");
      const addCanvasFrame = (component: typeof overviewPage, width: number, height: number) => {
        const frame = mkArenaFrame({
          site: studio.site,
          name: component.name,
          component,
          width,
          height,
          widthMode: "fixed",
          heightMode: "fixed",
        });
        mixed.children.push(frame);
        return frame;
      };
      addCanvasFrame(overviewPage, 4067, 3520);
      addCanvasFrame(componentsPage, 1546, 1449);
      addCanvasFrame(reviewPage, 2794, 18402);
    });
    const overviewArena = ensure(
      studio.site.pageArenas.find((a) => a.component === overviewPage),
      "Overview arena",
    );
    const mixedArena = studio.site.arenas[0];
    vi.spyOn(studio, "currentArena", "get").mockReturnValue(mixedArena);
    expect(overviewArena).toBeTruthy();

    history.replace("/projects/project/preview#/" + encodeURIComponent(overviewPage.pageMeta!.path.slice(1)));
    await ctx.parseRoute();
    expect([ctx.viewportPinned, ctx.viewport, ctx.width, ctx.height]).toEqual([
      false,
      "custom",
      4067,
      3520,
    ]);

    await ctx.pushComponent(componentsPage);
    expect([ctx.viewportPinned, ctx.viewport, ctx.width, ctx.height]).toEqual([
      false,
      "custom",
      1546,
      1449,
    ]);

    await ctx.pushComponent(reviewPage);
    expect([ctx.viewportPinned, ctx.viewport, ctx.width, ctx.height]).toEqual([
      false,
      "custom",
      2794,
      2096,
    ]);
  } finally {
    ctx.dispose();
    studio.dispose();
  }
});

test("exiting a comment-linked preview preserves the complete editor URL", async () => {
  const { ctx, history } = await setup();
  const studio = ctx.studioCtx;
  try {
    history.replace("/projects/project");
    await studio.changeUnsafe(() => studio.addComponent("Preview page", { type: ComponentType.Page }));
    const frame = ensure(getArenaFrames(studio.currentArena)[0], "Preview frame");
    const view = ensure(studio.tryGetViewCtxForFrame(frame), "Preview view");
    vi.spyOn(studio, "getPreviewInitialViewCtx").mockResolvedValue(view);
    history.replace("/projects/project?comment=thread&arena=canvas&arena_type=custom&branch=design");
    await ctx.toggleLiveMode();
    expect(ctx.isLive).toBe(true);
    await ctx.stopLiveMode();
    expect(history.location.pathname).toBe("/projects/project");
    const search = new URLSearchParams(history.location.search);
    expect(search.get("comment")).toBe("thread");
    expect(search.get("arena")).toBe("canvas");
    expect(search.get("arena_type")).toBe("custom");
    expect(search.get("branch")).toBe("design");
  } finally {
    ctx.dispose();
    ctx.studioCtx.dispose();
  }
});

test.each([
  { visible: true, threadId: "thread" },
  { visible: false, threadId: "thread" },
  { visible: true, threadId: undefined },
  { visible: false, threadId: undefined },
  { visible: true, threadId: "thread", panelsHidden: true },
])("preserves comments visibility through preview (%j)", async ({ visible, threadId, panelsHidden = false }) => {
  const { studioCtx: studio, history } = fakeStudioCtx();
  await waitFor(() => expect(studio.initialRouteReady).toBe(true));
  const focus = vi.spyOn(studio, "focusCommentThread").mockImplementation(async (id) => {
    if (id) {
      studio.commentsCtx.handleOpenCommentThreadDialog(toOpaque(id));
      return true;
    }
    return false;
  });
  const ctx = new PreviewCtx({ history } as unknown as HostFrameCtx, studio);
  try {
    await studio.changeUnsafe(() => studio.addComponent("Preview page", { type: ComponentType.Page }));
    const frame = ensure(getArenaFrames(studio.currentArena)[0], "Preview frame");
    const view = ensure(studio.tryGetViewCtxForFrame(frame), "Preview view");
    vi.spyOn(studio, "getPreviewInitialViewCtx").mockResolvedValue(view);
    if (threadId) {
      const search = new URLSearchParams(history.location.search);
      search.set("comment", threadId);
      history.replace({ ...history.location, search: `?${search}` });
      await waitFor(() => expect(focus).toHaveBeenCalledWith(threadId));
    }
    if (studio.showCommentsPanel !== visible) { studio.toggleCommentsPanel(); }
    if (panelsHidden) { studio.togglePanels(); }
    const editorLocation = history.location;
    await ctx.toggleLiveMode();
    expect(ctx.isLive).toBe(true);
    expect(studio.showCommentsPanel).toBe(visible);
    expect(studio.panelsHidden).toBe(panelsHidden);
    focus.mockClear();
    await ctx.stopLiveMode();
    // Studio's route listener resumes after its branch-resolution await.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ctx.isLive).toBe(false);
    expect(history.location.pathname).toBe(editorLocation.pathname);
    expect(history.location.search).toBe(editorLocation.search);
    expect(studio.showCommentsPanel).toBe(visible);
    expect(studio.panelsHidden).toBe(panelsHidden);
    if (threadId && (!visible || panelsHidden)) { expect(focus).not.toHaveBeenCalled(); }
    if (threadId && visible && !panelsHidden) { expect(focus).toHaveBeenCalledWith(threadId); }
  } finally {
    ctx.dispose();
    studio.dispose();
  }
});

test("Preview operations await the host history bridge before reporting their state", async () => {
  const { ctx, history } = await setup();
  await ctx.parseRoute();
  const host = createMemoryHistory({
    initialEntries: ["/projects/project/preview#/groups"],
  });
  ctx.hostFrameCtx = { history: host } as unknown as HostFrameCtx;
  vi.spyOn(ctx, "getLocation").mockImplementation(async () => host.location);
  const push = vi.spyOn(history, "push").mockImplementation((location) => {
    setTimeout(() => host.push(location), 20);
  });
  let done = false;
  const pending = ctx
    .pushViewport({ viewport: "custom", width: 1440, height: 720 })
    .then(() => {
      done = true;
    });
  await new Promise((r) => setTimeout(r, 0));
  expect(done).toBe(false);
  await pending;
  expect([ctx.width, ctx.height]).toEqual([1440, 720]);
  expect(ctx.isLive).toBe(true);
  await ctx.stopLiveMode();
  expect(ctx.isLive).toBe(false);
  push.mockRestore();
});

test.each(["phone", "tablet", "custom"] as const)(
  "%s viewport maps to custom dimensions and survives page navigation",
  async (viewport) => {
    const { ctx, history } = await setup();
    await ctx.parseRoute();
    await ctx.pushViewport({ viewport, width: 844, height: 390 });
    await ctx.parseRoute();
    await ctx.handleNavigation("/details");
    expect(history.location.hash).toBe("#/details");
    const reopened = await setup(history.location.search);
    await reopened.ctx.parseRoute();
    expect(reopened.ctx.viewport).toBe("custom");
    expect([reopened.ctx.width, reopened.ctx.height]).toEqual([844, 390]);
  },
);

test("invalid dimensions fall back to legacy device size or default viewport, never NaN or a fractional viewport", async () => {
  const { ctx } = await setup("#viewport=phone&width=NaN&height=300.5");
  await ctx.parseRoute();
  expect([ctx.viewport, ctx.width, ctx.height]).toEqual(["custom", 390, 844]);
  const { ctx: tablet } = await setup("#viewport=tablet&width=NaN&height=300.5");
  await tablet.parseRoute();
  expect([tablet.viewport, tablet.width, tablet.height]).toEqual(["custom", 768, 1024]);
  const { ctx: custom } = await setup("#viewport=custom&width=NaN&height=300.5");
  await custom.parseRoute();
  expect([custom.viewport, custom.width, custom.height]).toEqual(["custom", 320, 480]);
  tablet.dispose();
  custom.dispose();
});

test("native navigation keeps business paths and encoded context inside Preview history", async () => {
  const { ctx, history } = await setup();
  await ctx.parseRoute();
  await ctx.pushViewport({ viewport: "custom", width: 1440, height: 720 });
  await ctx.handleNavigation(
    "/req-075/regular?role=%E8%BF%90%E8%90%A5&recordId=42#sql",
  );
  expect(history.location.hash).toBe(
    "#/req-075/regular?role=%E8%BF%90%E8%90%A5&recordId=42#sql",
  );
  expect(ctx.pageQuery).toEqual({ role: "运营", recordId: "42" });
  expect(ctx.pageHash).toBe("#sql");
  expect([ctx.width, ctx.height]).toEqual([1440, 720]);
  await ctx.handleNavigation("/req-075/groups?role=%E8%BF%90%E8%90%A5&page=3");
  expect(history.location.hash).toBe(
    "#/req-075/groups?role=%E8%BF%90%E8%90%A5&page=3",
  );
  expect(ctx.pageQuery).toEqual({ role: "运营", page: "3" });
  expect(ctx.pageHash).toBe("");
});

test("a standalone presentation reads the hash route and retains its short code", async () => {
  const { ctx, history } = await setup();
  history.replace("/d/0123456789?branch=design#/groups?tag=a&tag=b#rules");
  await ctx.parseRoute();
  expect(ctx.full).toBe(true);
  expect(ctx.previewData?.presentationCode).toBe("0123456789");
  expect(ctx.pageQuery).toEqual({ tag: ["a", "b"] });
  await ctx.handleNavigation("/details/42");
  expect(history.location.pathname).toBe("/d/0123456789");
  expect(history.location.hash).toBe("#/details/42");
});

test("explicit addresses for another presentation stay outside the current draft route", async () => {
  const { ctx, history } = await setup();
  history.replace("/d/0123456789#/groups?tag=a");
  await ctx.parseRoute();
  expect(ctx.hrefForNavigation("/d/abcdefghij#/details/7")).toBeUndefined();
  expect(ctx.hrefForNavigation("/d/0123456789#/details/7")).toContain(
    "/d/0123456789#/details/7",
  );
  expect(ctx.hrefForNavigation("http://[")).toBeUndefined();
  expect(history.location.hash).toBe("#/groups?tag=a");
});

test("modified links carry the same variant settings as ordinary business navigation", async () => {
  const { ctx, history } = await setup();
  await ctx.parseRoute();
  const variant = mkVariant({ name: "compact" });
  mkComponentVariantGroup({
    param: mkParam({
      name: "size",
      type: typeFactory.text(),
      paramType: "state",
    }),
    variants: [variant],
  });
  if (!ctx.previewData) {
    throw new Error("Expected preview data");
  }
  ctx.previewData = { ...ctx.previewData, allVariants: [variant] };
  const samePage = new URL(ctx.hrefForNavigation("?tab=next") as string);
  expect(new URLSearchParams(samePage.search).get("variants")).toBe(
    '{"size":"compact"}',
  );
  const nextPage = new URL(ctx.hrefForNavigation("/details") as string);
  expect(new URLSearchParams(nextPage.search).has("variants")).toBe(false);
  await ctx.handleNavigation("/details");
  expect(nextPage.search).toBe(history.location.search);
});

test("a malformed authority-like hash cannot crash draft presentation parsing", async () => {
  const { ctx, history } = await setup();
  history.replace("/d/0123456789#//");
  await ctx.parseRoute();
  expect(ctx.isLive).toBe(true);
  expect(ctx.previewPath).toBe("//");
  expect(ctx.component).toBeUndefined();
});

async function navigationSetup() {
  const history = createMemoryHistory({
    initialEntries: ["/projects/project"],
  });
  const { studioCtx: studio } = fakeStudioCtx({ siteInfo: { id: toOpaque("project") } });
  await waitFor(() => expect(studio.initialRouteReady).toBe(true));
  studio.appCtx.history = history;
  const ctx = new PreviewCtx({ history } as unknown as HostFrameCtx, studio);
  history.push("/projects/project/preview#/groups");
  return { ctx, history };
}

test("Preview back/forward stay within business page history, preserving viewport and editor exit", async () => {
  const { ctx, history } = await navigationSetup();
  try {
    await ctx.parseRoute();
    const go = vi.spyOn(history, "go");
    expect([ctx.canGoBack, ctx.canGoForward]).toEqual([false, false]);
    await ctx.goBack();
    expect(history.location.hash).toBe("#/groups");
    await ctx.pushViewport({ viewport: "phone", width: 390, height: 844 });
    expect(ctx.canGoBack).toBe(false);
    await ctx.handleNavigation("/details?record=42#sql");
    expect([ctx.canGoBack, ctx.canGoForward]).toEqual([true, false]);
    await ctx.pushViewport({ viewport: "custom", width: 1280, height: 720 });
    await ctx.goBack();
    expect(ctx.previewPath).toBe("/groups");
    expect([ctx.width, ctx.height]).toEqual([1280, 720]);
    expect([ctx.canGoBack, ctx.canGoForward]).toEqual([false, true]);
    await ctx.goForward();
    expect(ctx.previewPath).toBe("/details");
    expect(ctx.pageQuery).toEqual({ record: "42" });
    expect(ctx.pageHash).toBe("#sql");
    expect([ctx.canGoBack, ctx.canGoForward]).toEqual([true, false]);
    await ctx.goForward();
    expect(go).not.toHaveBeenCalled();
    await ctx.stopLiveMode();
    expect(history.location.pathname).toBe("/projects/project");
    expect([ctx.canGoBack, ctx.canGoForward]).toEqual([false, false]);
    history.push("/projects/project/preview#/groups");
    expect([ctx.canGoBack, ctx.canGoForward]).toEqual([false, false]);
  } finally {
    ctx.dispose();
  }
});

test("Preview unwinds history when navigating back to an earlier page", async () => {
  const { ctx } = await navigationSetup();
  try {
    await ctx.parseRoute();
    await ctx.pushViewport({ viewport: "phone", width: 390, height: 844 });
    await ctx.handleNavigation("/categories");
    await ctx.handleNavigation("/form");
    await ctx.handleNavigation("/success");
    expect([ctx.canGoBack, ctx.canGoForward]).toEqual([true, false]);

    await ctx.handleNavigation("/groups");
    expect(ctx.previewPath).toBe("/groups");
    expect([ctx.canGoBack, ctx.canGoForward]).toEqual([false, false]);
    expect([ctx.viewport, ctx.width, ctx.height]).toEqual(["custom", 390, 844]);
  } finally {
    ctx.dispose();
  }
});

test("query/hash navigation and a new destination after back update Preview history; refresh keeps it", async () => {
  const { ctx, history } = await navigationSetup();
  try {
    await ctx.parseRoute();
    await ctx.handleNavigation("/groups?page=2");
    await ctx.handleNavigation("#section");
    await ctx.goBack();
    expect(ctx.pageQuery).toEqual({ page: "2" });
    expect(ctx.pageHash).toBe("");
    expect(ctx.canGoForward).toBe(true);
    const location = history.location;
    ctx.refresh();
    expect(ctx.refreshKey).toBe(1);
    expect(history.location).toBe(location);
    expect(ctx.canGoForward).toBe(true);
    await ctx.handleNavigation("/other");
    expect(ctx.canGoForward).toBe(false);
    await ctx.goBack();
    expect(ctx.pageQuery).toEqual({ page: "2" });
  } finally {
    ctx.dispose();
  }
});

test("Preview traversal awaits the host bridge and ignores repeated clicks during navigation", async () => {
  const { ctx, history } = await navigationSetup();
  try {
    await ctx.parseRoute();
    await ctx.handleNavigation("/details");
    const appHistory = createMemoryHistory();
    ctx.studioCtx.appCtx.history = appHistory;
    const replace = vi
      .spyOn(appHistory, "replace")
      .mockImplementation((location) => {
        setTimeout(() => history.replace(location), 20);
      });
    const pending = ctx.goBack();
    await ctx.goBack();
    expect(replace).toHaveBeenCalledTimes(1);
    expect(ctx.previewPath).toBe("/details");
    await pending;
    expect(ctx.previewPath).toBe("/groups");
    expect([ctx.canGoBack, ctx.canGoForward]).toEqual([false, true]);
    await ctx.goForward();
    expect(ctx.previewPath).toBe("/details");
    expect([ctx.canGoBack, ctx.canGoForward]).toEqual([true, false]);
  } finally {
    ctx.dispose();
  }
});

test("relative links, query-only links, repeated values and anchors share business resolution", async () => {
  const { ctx, history } = await setup();
  history.replace(
    "/projects/project/preview?branch=design#/coupons/42?tag=a&tag=b",
  );
  await ctx.parseRoute();
  expect(ctx.pageQuery).toEqual({ tag: ["a", "b"] });
  await ctx.handleNavigation("?branch=business&tag=c&tag=d");
  expect(ctx.previewPath).toBe("/coupons/42");
  expect(ctx.previewData?.branchName).toBe("design");
  expect(ctx.pageQuery).toEqual({ branch: "business", tag: ["c", "d"] });
  await ctx.handleNavigation("#rules");
  expect(ctx.pageHash).toBe("#rules");
  await ctx.handleNavigation("../list");
  expect(ctx.previewPath).toBe("/list");
  expect(history.location.hash).toBe("#/list");
});

test("non-page targets stay in presentation context, not business routes", async () => {
  const { ctx, history } = await setup();
  const component = mkComponent({
    name: "Widget",
    type: ComponentType.Plain,
    tplTree: mkTplTagX("div"),
  });
  ctx.studioCtx.site.components.push(component);
  history.replace(`/projects/project/preview?component=${component.uuid}#/`);
  await ctx.parseRoute();
  expect(ctx.component).toBe(component);
  expect(ctx.previewPath).toBe("/");
  await ctx.pushViewport({ viewport: "phone", width: 390, height: 844 });
  expect(new URLSearchParams(history.location.search).get("component")).toBe(
    component.uuid,
  );
  await ctx.handleNavigation("?tab=second");
  expect(ctx.component).toBe(component);
  expect(ctx.pageQuery).toEqual({ tab: "second" });
  expect(new URLSearchParams(history.location.search).get("component")).toBe(
    component.uuid,
  );
  const href = new URL(ctx.hrefForNavigation("#details") as string);
  expect(new URLSearchParams(href.search).get("component")).toBe(
    component.uuid,
  );
  await ctx.handleNavigation("#details");
  expect(ctx.component).toBe(component);
  expect(ctx.pageHash).toBe("#details");
  await ctx.handleNavigation("/missing");
  expect(ctx.component).toBeUndefined();
  expect(new URLSearchParams(history.location.search).has("component")).toBe(
    false,
  );
});

test("opening a presentation preserves the current draft page and separates branch from business query", async () => {
  const { ctx, history } = await setup();
  history.replace(
    "/projects/project/preview?branch=design#/coupons/42?branch=business&tag=a&tag=b#rules",
  );
  await ctx.parseRoute();
  ctx.studioCtx.previewCtx = ctx;
  const create = vi.fn().mockResolvedValue({ code: "0123456789" });
  ctx.studioCtx.appCtx.api.createPresentation = create;
  const location = await getUrlsForLiveMode(ctx.studioCtx, true);
  expect(create).toHaveBeenCalledExactlyOnceWith("project");
  expect(location).toEqual({
    pathname: "/d/0123456789",
    search: "?branch=design",
    hash: "#/coupons/42?branch=business&tag=a&tag=b#rules",
  });
});

test("Presentation maps legacy phone viewport to custom dimensions", async () => {
  const { ctx, history } = await setup();
  const studio = ctx.studioCtx;
  try {
    await studio.changeUnsafe(() => {
      studio.addComponent("Detail", { type: ComponentType.Page });
    });
    const detail = ensure(studio.site.components.find((c) => c.name === "Detail"), "Detail page");
    ensure(detail.pageMeta, "Detail pageMeta").path = "/detail";
    history.replace("/d/0123456789?viewport=phone&width=430&height=932#/groups");
    await ctx.parseRoute();
    expect(ctx.full).toBe(true);
    expect(ctx.viewport).toBe("custom");
    await ctx.handleNavigation("/detail");
    expect(new URLSearchParams(history.location.search).get("viewport")).toBe("custom");
    expect(new URLSearchParams(history.location.search).get("width")).toBe("430");
    await ctx.goBack();
    expect(new URLSearchParams(history.location.search).get("viewport")).toBe("custom");
  } finally { ctx.dispose(); studio.dispose(); }
});

test("native route snapshots retain identity for a no-op parse and publish immutable model references", async () => {
  const { ctx, history } = await setup();
  const component = mkComponent({ name: "Widget", type: ComponentType.Plain, tplTree: mkTplTagX("div") });
  ctx.studioCtx.site.components.push(component);
  history.replace(`/projects/project/preview?component=${component.uuid}#/`);
  await ctx.parseRoute();
  const state = ctx.store.getState();
  const changed = vi.fn();
  const stop = ctx.store.subscribe(changed);
  await ctx.parseRoute();
  expect(ctx.store.getState()).toBe(state);
  expect(changed).not.toHaveBeenCalled();
  const route = state.previewData;
  expect(typeof route?.componentPath).toBe("object");
  if (route && typeof route.componentPath !== "string") {
    expect(route.componentPath.component).toEqual({ uid: component.uid, type: "Component" });
    expect(route.componentPath.component).not.toBe(component);
    expect(Object.isFrozen(route.componentPath.component)).toBe(true);
  }
  ctx.dispose();
  ctx.refresh();
  await ctx.parseRoute();
  expect(changed).not.toHaveBeenCalled();
  stop();
});

test("target labels publish after a completed model event and preserve unaffected row identities", async () => {
  const { ctx, history } = await setup();
  ctx.dispose();
  const first = mkComponent({ name: "First", type: ComponentType.Plain, tplTree: mkTplTagX("div") });
  const second = mkComponent({ name: "Second", type: ComponentType.Plain, tplTree: mkTplTagX("div") });
  ctx.studioCtx.site.components.push(first, second);
  const listeners = new Set<Parameters<StudioCtx["subscribeModelChanges"]>[0]>();
  ctx.studioCtx.subscribeModelChanges = (listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  const preview = new PreviewCtx({ history } as unknown as HostFrameCtx, ctx.studioCtx);
  await preview.parseRoute();
  const before = preview.store.getState().targets;
  first.name = "Renamed";
  expect(before[0].name).toBe("First");
  const changeNode = { inst: first, field: "name" };
  const summary = { changes: [{ type: "update", changeNode, path: [{ inst: ctx.studioCtx.site, field: "components" }, changeNode], oldValue: "First", newValue: "Renamed" }] } as ChangeSummary;
  listeners.forEach((listener) => listener({ type: "commit", summary }));
  const after = preview.store.getState().targets;
  expect(after[0].name).toBe("Renamed");
  expect(after[1]).toBe(before[1]);
  expect(Object.isFrozen(after[0])).toBe(true);
  preview.dispose();
  expect(listeners.size).toBe(0);
});

test("Preview synchronizes and unwinds non-ASCII routes whose hash gets percent-encoded by the browser", async () => {
  const { ctx, history } = await navigationSetup();
  try {
    const push = history.push.bind(history);
    const replace = history.replace.bind(history);
    const encodeLocation = (to: To) =>
      typeof to === "string" || !to.hash
        ? to
        : { ...to, hash: new URL(`/${to.hash}`, "https://route.invalid").hash };
    vi.spyOn(history, "push").mockImplementation((to, state) => push(encodeLocation(to), state));
    vi.spyOn(history, "replace").mockImplementation((to, state) => replace(encodeLocation(to), state));
    await ctx.parseRoute();
    await ctx.handleNavigation("/p-00-个人中心");
    await ctx.handleNavigation("/q-01-选择分类");
    await ctx.handleNavigation("/q-02-填写反馈");
    expect([ctx.canGoBack, ctx.canGoForward]).toEqual([true, false]);

    await ctx.handleNavigation("/q-01-选择分类");
    expect(ctx.previewPath).toBe("/q-01-%E9%80%89%E6%8B%A9%E5%88%86%E7%B1%BB");
    expect([ctx.canGoBack, ctx.canGoForward]).toEqual([true, false]);

    await ctx.handleNavigation("/p-00-个人中心");
    expect(ctx.previewPath).toBe("/p-00-%E4%B8%AA%E4%BA%BA%E4%B8%AD%E5%BF%83");
    expect([ctx.canGoBack, ctx.canGoForward]).toEqual([true, false]);
  } finally {
    ctx.dispose();
  }
});
