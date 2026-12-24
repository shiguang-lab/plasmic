import { StudioErrorBoundary } from "@/wab/client/components/studio/StudioErrorBoundary";
import { ModelSnapshots } from "@/wab/client/studio-ctx/model-snapshots";
import { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import { StudioSelection } from "@/wab/client/studio-ctx/studio-selection";
import { createSite } from "@/wab/shared/core/sites";
import { mkArenaFrame } from "@/wab/shared/Arenas";
import { ComponentType, mkComponent } from "@/wab/shared/core/components";
import { mkTplTagX } from "@/wab/shared/core/tpls";
import { act, fireEvent, screen } from "@testing-library/react";
import React from "react";
import { createRoot } from "react-dom/client";
import { mock } from "vitest-mock-extended";

const handleErrorMock = vi.hoisted(() => vi.fn());
vi.mock("@/wab/client/ErrorNotifications", async (original) => ({
  ...(await original<typeof import("@/wab/client/ErrorNotifications")>()),
  handleError: handleErrorMock,
}));

describe("StudioErrorBoundary", () => {
  afterEach(() => {
    handleErrorMock.mockClear();
  });

  it("isolates subtree errors under React 19 createRoot and recovers on retry or selection change", async () => {
    const site = createSite();
    const comp = mkComponent({
      name: "Page",
      type: ComponentType.Page,
      tplTree: mkTplTagX("div"),
    });
    const frameA = mkArenaFrame({ site, component: comp, name: "A", width: 400, height: 300 });
    const frameB = mkArenaFrame({ site, component: comp, name: "B", width: 400, height: 300 });
    const models = new ModelSnapshots();
    const selection = new StudioSelection(() => models);
    const studioCtx = mock<StudioCtx>();
    Object.defineProperties(studioCtx, {
      selectionStore: { value: selection.store },
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const uncaught: unknown[] = [];
    const root = createRoot(host, {
      onUncaughtError: (error) => uncaught.push(error),
    });

    let shouldThrow = true;
    function Volatile() {
      if (shouldThrow) {
        throw new Error("boom in overlay");
      }
      return <div data-testid="recovered">Recovered</div>;
    }

    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await act(async () => {
        root.render(
          <div data-testid="shell">
            <div data-testid="sibling">Canvas still alive</div>
            <StudioErrorBoundary
              studioCtx={studioCtx}
              fallbackWrapperClassName="canvas-editor__right-pane-viewport"
              fallbackClassName="canvas-editor__right-pane"
            >
              <Volatile />
            </StudioErrorBoundary>
          </div>,
        );
      });

      expect(uncaught).toHaveLength(0);
      expect(host.childElementCount).toBe(1);
      expect(screen.getByTestId("sibling")).toBeTruthy();
      expect(handleErrorMock).toHaveBeenCalledTimes(1);
      const fallbackWrapper = host.querySelector(".canvas-editor__right-pane-viewport");
      expect(fallbackWrapper).toBeTruthy();
      expect(fallbackWrapper?.querySelector(".canvas-editor__right-pane")).toBeTruthy();

      shouldThrow = false;
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      });
      expect(screen.getByTestId("recovered")).toBeTruthy();

      // Now trigger an error again and verify selection change auto-recovers a fallback="none" boundary.
      shouldThrow = true;
      await act(async () => {
        root.render(
          <div data-testid="shell">
            <StudioErrorBoundary studioCtx={studioCtx} fallback="none">
              <Volatile />
            </StudioErrorBoundary>
          </div>,
        );
      });
      expect(handleErrorMock).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId("recovered")).toBeNull();

      shouldThrow = false;
      await act(async () => {
        selection.set(undefined, [frameA, frameB]);
      });
      expect(screen.getByTestId("recovered")).toBeTruthy();
    } finally {
      consoleError.mockRestore();
      await act(async () => root.unmount());
      host.remove();
      selection.dispose();
      models.dispose();
    }
  });
});
