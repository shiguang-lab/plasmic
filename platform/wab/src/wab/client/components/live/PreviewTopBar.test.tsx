import { createStudioUiEnvironmentFixture } from "@/wab/client/__testonly__/studio-ui-environment";
import { PreviewTopBar } from "@/wab/client/components/live/PreviewTopBar";
import { HistoryProvider } from "@/wab/client/route/HistoryProvider";
import {
  act,
  cleanup,
  fireEvent,
  render as renderWithTestingLibrary,
  screen,
  waitFor,
} from "@testing-library/react";
import { createMemoryHistory } from "history";
import React from "react";
const mocks = vi.hoisted(() => ({
  preview: {
    component: { uuid: "page", name: "Page1", kind: "page" },
    viewport: "desktop",
    viewportPinned: false,
    scaleMode: "fit" as "fit" | "actual",
    width: 1440,
    height: 900,
    studioCtx: {
      site: {
        components: [] as { uuid: string; name: string; kind: string }[],
      },
    },
    pushViewport: vi.fn(),
    followPageViewport: vi.fn(),
    setScaleMode: vi.fn(),
    pushComponent: vi.fn(),
    toggleLiveMode: vi.fn(),
    stopLiveMode: vi.fn(),
    goBack: vi.fn(),
    goForward: vi.fn(),
    refresh: vi.fn(),
    canGoBack: false,
    canGoForward: false,
  },
  variants: [] as object[],
  setDragRegion: vi.fn().mockResolvedValue(undefined),
}));
const environment = createStudioUiEnvironmentFixture();

vi.mock("@/wab/client/contexts/AppContexts", () => ({
  useTopFrameApi: () => ({ setDesktopTitleBarDragRegions: mocks.setDragRegion }),
}));
vi.mock("@/wab/client/components/live/PreviewCtx", () => ({
  usePreviewCtx: () => mocks.preview,
  usePreviewSelector: (_ctx: unknown, selector: (state: any) => unknown) => selector({
    previewData: { viewport: mocks.preview.viewport, width: mocks.preview.width, height: mocks.preview.height }, componentUuid: mocks.preview.component.uuid,
    targets: mocks.preview.studioCtx.site.components.length ? mocks.preview.studioCtx.site.components : [mocks.preview.component],
    hasVariants: mocks.variants.length > 0,
    isLive: true, navigating: false,
    viewportPinned: mocks.preview.viewportPinned,
    scaleMode: mocks.preview.scaleMode,
    navigationIndex: mocks.preview.canGoBack ? 1 : 0,
    navigationEntries: Array(mocks.preview.canGoForward ? 3 : 1),
  }),
}));
vi.mock("@/wab/client/contexts/StudioContexts", () => ({
  useStudioCtx: () => ({
    ...environment,
    site: {},
    siteInfo: {},
    appCtx: { appConfig: {} },
  }),
}));
vi.mock("@/wab/client/components/top-bar/VariantsComboSelect", () => ({
  default: () => <button>Configured variants</button>,
}));
vi.mock("@/wab/client/components/top-bar/BranchSwitcher", () => ({
  default: () => <button>Branches: main</button>,
}));
vi.mock("@/wab/client/components/widgets/Icon", () => ({ Icon: () => null }));
vi.mock("@/wab/client/i18n", () => ({
  useI18n: () => ({ t: (text: string) => text }),
}));
vi.mock("@/wab/shared/Variants", () => ({
  getAllVariantsForTpl: () => mocks.variants,
  isBaseVariant: () => false,
  isPrivateStyleVariant: () => false,
  isScreenVariant: () => false,
  isStyleOrCodeComponentVariant: () => false,
}));
vi.mock("@/wab/shared/core/components", () => ({
  isCodeComponent: () => false,
  isFrameComponent: (c: { kind: string }) => c.kind === "artboard",
  isPageComponent: (c: { kind: string }) => c.kind === "page",
  isReusableComponent: (c: { kind: string }) => c.kind === "component",
}));
vi.mock("@/wab/shared/sort", () => ({
  naturalSort: (items: object[]) => items,
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  mocks.variants = [];
  environment.uiEnvironment.store.setState({ brand: undefined, showBranching: true });
  vi.clearAllMocks();
  mocks.preview.canGoBack = false;
  mocks.preview.canGoForward = false;
  mocks.preview.viewport = "desktop";
  mocks.preview.viewportPinned = false;
  mocks.preview.scaleMode = "fit";
  mocks.preview.width = 1440;
  mocks.preview.height = 900;
  mocks.preview.studioCtx.site.components = [];
});
function render(children: React.ReactNode) {
  const history = createMemoryHistory();
  return renderWithTestingLibrary(children, {
    wrapper: ({ children: content }) => (
      <HistoryProvider history={history}>{content}</HistoryProvider>
    ),
  });
}
test.each([[393, 852], [834, 1194], [1440, 900]] as const)("custom dimensions display exact size without device mode or rotation controls (%i × %i)", (width, height) => {
  mocks.preview.viewport = "custom";
  mocks.preview.width = width;
  mocks.preview.height = height;
  render(<PreviewTopBar />);
  expect(screen.getByRole("button", { name: "Preview viewport" }).textContent).toContain(`${width} × ${height}`);
  expect(screen.queryByRole("radio", { name: /Phone$/ })).toBeNull();
  expect(screen.queryByRole("radio", { name: /Tablet$/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Switch to landscape" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Switch to portrait" })).toBeNull();
});
test("omits sharing and shows more only when variants exist", () => {
  const view = render(<PreviewTopBar />);
  expect(screen.queryByRole("button", { name: "More" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
  view.unmount();
  mocks.variants = [{}];
  render(<PreviewTopBar />);
  expect(screen.getByRole("button", { name: "More" })).toBeTruthy();
});
test("keeps desktop chrome out of the browser preview", () => {
  const { container } = render(<PreviewTopBar />);
  expect(container.querySelector("[data-desktop-titlebar]")).toBeNull();
  expect(container.querySelector("[data-desktop-update-slot]")).toBeNull();
  expect(mocks.setDragRegion).not.toHaveBeenCalled();
});
test.each(["darwin", "win32"])("registers empty preview regions and cleans up on %s", (platform) => {
  vi.stubGlobal("navigator", { userAgent: `PlasmicDesktop/${platform}` });
  let updateRegions = () => {};
  vi.stubGlobal("ResizeObserver", class {
    constructor(update: () => void) { updateRegions = update; }
    observe() {}
    disconnect() {}
  });
  const { container, unmount } = render(<PreviewTopBar />);
  expect(Boolean(container.querySelector('[data-desktop-titlebar="mac"]'))).toBe(platform === "darwin");
  const updateSlot = container.querySelector(
    '[data-desktop-update-slot="header"]',
  );
  expect(updateSlot).toBeTruthy();
  expect(
    updateSlot?.previousElementSibling?.contains(
      screen.getByRole("button", { name: "Select component" }),
    ),
  ).toBe(true);
  expect(updateSlot?.previousElementSibling?.contains(updateSlot)).toBe(false);
  expect(
    updateSlot?.parentElement?.contains(
      screen.getByRole("button", { name: "Exit preview" }),
    ),
  ).toBe(false);
  const root = container.firstElementChild;
  const left = updateSlot?.parentElement;
  const center = screen.getByRole("button", { name: "Preview viewport" }).parentElement;
  const right = screen.getByRole("button", { name: "Exit preview" }).parentElement?.parentElement;
  let leftWidth = 400;
  const rect = (x: number, y: number, width: number, height = 42) =>
    ({ x, y, left: x, right: x + width, top: y, bottom: y + height, width, height, toJSON() {} });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this === root) { return rect(8, 8, 1584); }
    if (this === left) { return rect(8, 8, leftWidth); }
    if (this === center) { return rect(600, 8, 400); }
    if (this === right) { return rect(1500, 8, 92); }
    return rect(0, 0, 0, 0);
  });
  updateRegions();
  expect(mocks.setDragRegion).toHaveBeenLastCalledWith([
    ...(platform === "darwin" ? [{ left: 8, top: 8, width: 80, height: 42 }] : []),
    { left: 408, top: 8, width: 192, height: 42 },
    { left: 1000, top: 8, width: 500, height: 42 },
  ]);

  // Showing the 32px update control and 12px gap must also shrink the drag region.
  leftWidth = 444;
  updateRegions();
  expect(mocks.setDragRegion).toHaveBeenLastCalledWith([
    ...(platform === "darwin" ? [{ left: 8, top: 8, width: 80, height: 42 }] : []),
    { left: 452, top: 8, width: 148, height: 42 },
    { left: 1000, top: 8, width: 500, height: 42 },
  ]);

  // The viewport controls move to a second row in a narrower window.
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
    if (this === root) { return rect(8, 8, 984, 96); }
    if (this === left) { return rect(8, 8, 400); }
    if (this === center) { return rect(300, 62, 400); }
    if (this === right) { return rect(900, 8, 92); }
    return rect(0, 0, 0, 0);
  });
  updateRegions();
  expect(mocks.setDragRegion).toHaveBeenLastCalledWith([
    ...(platform === "darwin" ? [{ left: 8, top: 8, width: 80, height: 42 }] : []),
    { left: 408, top: 8, width: 492, height: 42 },
    { left: 8, top: 50, width: 984, height: 12 },
    { left: 8, top: 62, width: 292, height: 42 },
    { left: 700, top: 62, width: 292, height: 42 },
  ]);
  unmount();
  expect(mocks.setDragRegion).toHaveBeenLastCalledWith([]);
});
test("returns to the editor without a code generation entry", () => {
  render(<PreviewTopBar />);
  const back = screen.getByRole("button", { name: "Exit preview" });
  expect(screen.queryByRole("button", { name: "Code" })).toBeNull();
  fireEvent.click(back);
  expect(mocks.preview.stopLiveMode).toHaveBeenCalledOnce();
});
test("displays the current name and preserves page, component and artboard navigation", async () => {
  const page = { uuid: "page2", name: "Page2", kind: "page" };
  const component = {
    uuid: "component",
    name: "CustomerCard",
    kind: "component",
  };
  const artboard = {
    uuid: "artboard",
    name: "OverviewArtboard",
    kind: "artboard",
  };
  mocks.preview.studioCtx.site.components = [
    mocks.preview.component,
    page,
    component,
    artboard,
  ];
  render(<PreviewTopBar />);
  expect(screen.getByText("Page1")).toBeTruthy();
  const trigger = screen.getByRole("button", { name: "Select component" });
  expect(screen.queryByRole("combobox")).toBeNull();
  fireEvent.click(trigger);
  expect(await screen.findByText("Pages")).toBeTruthy();
  expect(screen.getByText("Components")).toBeTruthy();
  expect(screen.getByText("Artboards")).toBeTruthy();
  for (const target of [page, component, artboard]) {
    if (trigger.getAttribute("aria-expanded") === "false") {
      fireEvent.click(trigger);
    }
    fireEvent.click(await screen.findByRole("menuitem", { name: target.name }));
    expect(mocks.preview.pushComponent).toHaveBeenLastCalledWith(target);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  }
});
test("Escape closes the page dropdown without leaving preview", async () => {
  mocks.preview.studioCtx.site.components = [mocks.preview.component];
  render(<PreviewTopBar />);
  const trigger = screen.getByRole("button", { name: "Select component" });
  fireEvent.click(trigger);
  fireEvent.keyDown(await screen.findByRole("menuitem", { name: "Page1" }), {
    key: "Escape",
  });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(mocks.preview.toggleLiveMode).not.toHaveBeenCalled();
});
test("Escape closes the size menu without leaving preview", async () => {
  render(<PreviewTopBar />);
  const viewport = screen.getByRole("button", { name: "Preview viewport" });
  fireEvent.click(viewport);
  const width = await screen.findByLabelText("Preview width");
  fireEvent.keyDown(width, { key: "Escape" });
  expect(viewport.getAttribute("aria-expanded")).toBe("false");
  expect(mocks.preview.toggleLiveMode).not.toHaveBeenCalled();
  fireEvent.click(viewport);
  fireEvent.keyDown(viewport, { key: "Escape" });
  expect(viewport.getAttribute("aria-expanded")).toBe("false");
});
test("clicking into the preview iframe closes the size menu on every opening", async () => {
  render(
    <>
      <PreviewTopBar />
      <iframe title="Page preview" />
    </>,
  );
  const viewport = screen.getByRole("button", { name: "Preview viewport" });
  const frame = screen.getByTitle("Page preview");
  for (let opening = 0; opening < 2; opening++) {
    viewport.focus();
    fireEvent.click(viewport);
    expect(viewport.getAttribute("aria-expanded")).toBe("true");
    fireEvent.blur(window);
    frame.focus();
    await waitFor(() =>
      expect(viewport.getAttribute("aria-expanded")).toBe("false"),
    );
    expect(document.activeElement).toBe(frame);
  }
  expect(mocks.preview.pushViewport).not.toHaveBeenCalled();
  expect(mocks.preview.toggleLiveMode).not.toHaveBeenCalled();
});
test("size inputs remain editable and clicking outside the popup closes it", async () => {
  render(<PreviewTopBar />);
  const viewport = screen.getByRole("button", { name: "Preview viewport" });
  fireEvent.click(viewport);
  const width = await screen.findByLabelText("Preview width");
  width.focus();
  fireEvent.blur(window);
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0));
  });
  fireEvent.mouseDown(width);
  fireEvent.change(width, { target: { value: "1280" } });
  expect(viewport.getAttribute("aria-expanded")).toBe("true");
  expect((width as HTMLInputElement).value).toBe("1280");
  fireEvent.mouseDown(document.body);
  await waitFor(() =>
    expect(viewport.getAttribute("aria-expanded")).toBe("false"),
  );
});
test("reopening dimensions reads current viewport and rejects fractional sizes", async () => {
  const view = render(<PreviewTopBar />);
  fireEvent.click(screen.getByRole("button", { name: "Preview viewport" }));
  const width = await screen.findByLabelText("Preview width");
  expect((width as HTMLInputElement).value).toBe("1440");
  fireEvent.change(width, { target: { value: "300.5" } });
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Apply" }).hasAttribute("disabled"),
    ).toBe(true),
  );
  fireEvent.change(width, { target: { value: "1280" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  expect(mocks.preview.pushViewport).toHaveBeenCalledWith({
    viewport: "custom",
    width: 1280,
    height: 900,
  });
  mocks.preview.width = 390;
  mocks.preview.height = 844;
  view.rerender(<PreviewTopBar />);
  fireEvent.click(screen.getByRole("button", { name: "Preview viewport" }));
  await waitFor(() =>
    expect(
      (screen.getByLabelText("Preview width") as HTMLInputElement).value,
    ).toBe("390"),
  );
});

test("shows branch switching in preview when branching is enabled", () => {
  environment.uiEnvironment.store.setState({ showBranching: true });
  render(<PreviewTopBar />);
  expect(screen.getByRole("button", { name: "Branches: main" })).toBeTruthy();
  act(() => { environment.uiEnvironment.store.setState({ showBranching: false }); });
  expect(screen.queryByRole("button", { name: "Branches: main" })).toBeNull();
  act(() => { environment.uiEnvironment.store.setState({ showBranching: true }); });
  expect(screen.getByRole("button", { name: "Branches: main" })).toBeTruthy();
});

test("preview navigation buttons follow availability and act only on Preview", () => {
  const view = render(<PreviewTopBar />);
  const back = screen.getByRole("button", { name: "Back" });
  const forward = screen.getByRole("button", { name: "Forward" });
  expect(back.hasAttribute("disabled")).toBe(true);
  expect(forward.hasAttribute("disabled")).toBe(true);
  fireEvent.click(back);
  fireEvent.click(forward);
  expect(mocks.preview.goBack).not.toHaveBeenCalled();
  expect(mocks.preview.goForward).not.toHaveBeenCalled();
  mocks.preview.canGoBack = true;
  mocks.preview.canGoForward = true;
  view.rerender(<PreviewTopBar dimensions={{ width: 1440, height: 900 }} />);
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  fireEvent.click(screen.getByRole("button", { name: "Forward" }));
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(mocks.preview.goBack).toHaveBeenCalledOnce();
  expect(mocks.preview.goForward).toHaveBeenCalledOnce();
  expect(mocks.preview.refresh).toHaveBeenCalledOnce();
  expect(mocks.preview.stopLiveMode).not.toHaveBeenCalled();
  expect(mocks.preview.toggleLiveMode).not.toHaveBeenCalled();
});


test("updates preview brand links from the native environment while mounted", () => {
  render(<PreviewTopBar />);
  expect(screen.getByRole("link", { name: "Back to dashboard" })).toBeTruthy();
  act(() => { environment.uiEnvironment.store.setState({ brand: { logoTooltip: "Project identity", logoHref: "/project-home", logoImgSrc: "/project-logo.svg", logoAlt: "Project logo" } }); });
  expect(screen.getByRole("link", { name: "Project identity" }).getAttribute("href")).toBe("/project-home");
  expect(screen.getByRole("img", { name: "Project logo" }).getAttribute("src")).toBe("/project-logo.svg");
  expect(screen.queryByRole("link", { name: "Back to dashboard" })).toBeNull();
});

test("shows scale percentage and Follow page / Responsive window / Fit-to-100% controls", async () => {
  mocks.preview.viewport = "custom";
  mocks.preview.width = 4067;
  mocks.preview.height = 3520;
  mocks.preview.viewportPinned = false;
  mocks.preview.scaleMode = "fit";
  render(
    <PreviewTopBar
      dimensions={{ width: 4067, height: 3520 }}
      scaleMetrics={{ scale: 0.32, fitScale: 0.32 }}
    />,
  );
  const trigger = screen.getByRole("button", { name: "Preview viewport" });
  expect(trigger.textContent).toContain("4067 × 3520 · 32%");
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByText("100%"));
  expect(mocks.preview.setScaleMode).toHaveBeenCalledWith("actual");
  fireEvent.click(screen.getByRole("button", { name: "Responsive window" }));
  expect(mocks.preview.pushViewport).toHaveBeenCalledWith({
    viewport: "desktop",
    width: 4067,
    height: 3520,
  });
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("button", { name: "Follow page" }));
  expect(mocks.preview.followPageViewport).toHaveBeenCalledOnce();
});
