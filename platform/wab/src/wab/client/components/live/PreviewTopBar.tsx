import styles from "./PreviewTopBar.module.less";
import { cx } from "@/wab/shared/common";
import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  CheckOutlined,
  CloseOutlined,
  DownOutlined,
  EllipsisOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import { Scrollbar } from "@shiguang2/components/esm/scrollbar";
import {
  Button,
  Dropdown,
  InputNumber,
  MenuProps,
  Popover,
  Segmented,
  Tooltip,
} from "antd";
import React, { useState } from "react";
import { useStore } from "zustand";
import { BrandLink } from "@/wab/client/components/BrandLink";
import {
  isViewportDimension,
  MAX_VIEWPORT_DIMENSION,
  MIN_VIEWPORT_DIMENSION,
  PreviewScaleMode,
  PreviewViewportMode,
} from "@/wab/client/components/live/preview-viewport";
import { usePreviewCtx, usePreviewSelector } from "@/wab/client/components/live/PreviewCtx";
import BranchSwitcher from "@/wab/client/components/top-bar/BranchSwitcher";
import VariantsComboSelect from "@/wab/client/components/top-bar/VariantsComboSelect";
import { Icon, SvgIcon } from "@/wab/client/components/widgets/Icon";
import { useTopFrameApi } from "@/wab/client/contexts/AppContexts";
import { useStudioCtx } from "@/wab/client/contexts/StudioContexts";
import { TopFrameApiArgs } from "@/wab/client/frame-ctx/top-frame-api";
import { useI18n } from "@/wab/client/i18n";
import ComponentIcon from "@/wab/client/plasmic/plasmic_kit/PlasmicIcon__Component";
import PageIcon from "@/wab/client/plasmic/plasmic_kit_design_system/icons/PlasmicIcon__Page";
import { ensure, spawn } from "@/wab/shared/common";
import { naturalSort } from "@/wab/shared/sort";

export function PreviewTopBar({
  dimensions,
  scaleMetrics,
}: {
  dimensions?: { width: number; height: number };
  scaleMetrics?: { scale: number; fitScale: number };
}) {

  const { t } = useI18n();
  const topFrameApi = useTopFrameApi();
  const isMacDesktop = navigator.userAgent.includes("PlasmicDesktop/darwin");
  const hasWindowOverlay =
    isMacDesktop || navigator.userAgent.includes("PlasmicDesktop/win32");
  const topBarRef = React.useRef<HTMLDivElement>(null);
  const leftGroupRef = React.useRef<HTMLDivElement>(null);
  const centerSectionRef = React.useRef<HTMLDivElement>(null);
  const rightGroupRef = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (!hasWindowOverlay) {
      return;
    }
    const root = ensure(topBarRef.current, "Preview top bar is mounted");
    const sections = [
      ensure(leftGroupRef.current, "Preview navigation is mounted"),
      ensure(centerSectionRef.current, "Preview viewport controls are mounted"),
      ensure(rightGroupRef.current, "Preview actions are mounted"),
    ];
    const update = () => {
      const bounds = root.getBoundingClientRect();
      const occupied = sections.map((section, index) => {
        const rect = section.getBoundingClientRect();
        return {
          left: rect.left + (isMacDesktop && index === 0 ? 80 : 0),
          right: rect.right,
          top: Math.max(bounds.top, rect.top),
          bottom: Math.min(bounds.bottom, rect.bottom),
        };
      });
      // Mirror only empty space into the main frame: Electron does not honor
      // drag regions inside the Studio iframe. Split rows for wrapped controls.
      const rows = Array.from(new Set([
        bounds.top, bounds.bottom,
        ...occupied.flatMap((rect) => [rect.top, rect.bottom]),
      ])).sort((a, b) => a - b);
      const regions: TopFrameApiArgs<"setDesktopTitleBarDragRegions"> = [];
      for (let row = 0; row < rows.length - 1; row++) {
        const top = rows[row];
        const bottom = rows[row + 1];
        let left = bounds.left;
        for (const rect of occupied
          .filter((occupiedRect) => occupiedRect.top < bottom && occupiedRect.bottom > top)
          .sort((a, b) => a.left - b.left)) {
          if (rect.left > left) {
            regions.push({ left, top, width: rect.left - left, height: bottom - top });
          }
          left = Math.max(left, rect.right);
        }
        if (bounds.right > left) {
          regions.push({ left, top, width: bounds.right - left, height: bottom - top });
        }
      }
      spawn(topFrameApi.setDesktopTitleBarDragRegions(regions));
    };
    const resizeObserver = new ResizeObserver(update);
    const observe = () => {
      resizeObserver.disconnect();
      [root, ...sections].forEach((element) => resizeObserver.observe(element));
      update();
    };
    const mutationObserver = new MutationObserver(observe);
    mutationObserver.observe(root, { childList: true, subtree: true });
    window.addEventListener("resize", update);
    observe();
    return () => {
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      window.removeEventListener("resize", update);
      spawn(topFrameApi.setDesktopTitleBarDragRegions([]));
    };
  }, [hasWindowOverlay, isMacDesktop, topFrameApi]);
  const previewCtx = usePreviewCtx();
  const viewportMode = usePreviewSelector(previewCtx, (state) => state.previewData?.viewport ?? "desktop");
  const viewportPinned = usePreviewSelector(previewCtx, (state) => state.viewportPinned);
  const scaleMode = usePreviewSelector(previewCtx, (state) => state.scaleMode);
  const previewWidth = usePreviewSelector(previewCtx, (state) => state.previewData?.width ?? 320);
  const previewHeight = usePreviewSelector(previewCtx, (state) => state.previewData?.height ?? 480);
  const componentUuid = usePreviewSelector(previewCtx, (state) => state.componentUuid);
  const targets = usePreviewSelector(previewCtx, (state) => state.targets);
  const hasVariants = usePreviewSelector(previewCtx, (state) => state.hasVariants);
  const canGoBack = usePreviewSelector(previewCtx, (state) => state.isLive && !state.navigating && state.navigationIndex > 0);
  const canGoForward = usePreviewSelector(previewCtx, (state) => state.isLive && !state.navigating && state.navigationIndex < state.navigationEntries.length - 1);
  const currentTarget = targets.find((target) => target.uuid === componentUuid);

  const previewPages = targets.filter((target) => target.kind === "page");
  const previewComponents = targets.filter((target) => target.kind === "component");
  const previewArtboards = targets.filter((target) => target.kind === "artboard");

  const [moreOpen, setMoreOpen] = useState(false);
  const [pageMenuOpen, setPageMenuOpen] = useState(false);
  const [sizeMenuOpen, setSizeMenuOpen] = useState(false);
  React.useEffect(() => {
    if (!sizeMenuOpen && !pageMenuOpen && !moreOpen) {
      return;
    }
    let timeout: number | undefined;
    const dismissOnFrameFocus = () => {
      // Iframe clicks do not bubble to Antd's outside-click listener. Wait for
      // the browser to update activeElement after the window loses focus.
      window.clearTimeout(timeout);
      timeout = window.setTimeout(() => {
        if (document.activeElement instanceof HTMLIFrameElement) {
          setSizeMenuOpen(false);
          setPageMenuOpen(false);
          setMoreOpen(false);
        }
      }, 0);
    };
    window.addEventListener("blur", dismissOnFrameFocus);
    return () => {
      window.removeEventListener("blur", dismissOnFrameFocus);
      window.clearTimeout(timeout);
    };
  }, [sizeMenuOpen, pageMenuOpen, moreOpen]);
  const renderPageLabel = (name: string, icon: SvgIcon) => (
    <span className={styles.pageLabel} title={name}>
      <Icon icon={icon} size={18} />
      <span>{name}</span>
    </span>
  );
  const pageMenuItems: MenuProps["items"] = [
    {
      key: "pages",
      type: "group" as const,
      label: t("Pages"),
      children: naturalSort(previewPages, (c) => c.name).map((c) => ({
        key: c.uuid,
        label: renderPageLabel(c.name, PageIcon),
      })),
    },
    {
      key: "components",
      type: "group" as const,
      label: t("Components"),
      children: naturalSort(previewComponents, (c) => c.name).map((c) => ({
        key: c.uuid,
        label: renderPageLabel(c.name, ComponentIcon),
      })),
    },
    {
      key: "artboards",
      type: "group" as const,
      label: t("Artboards"),
      children: previewArtboards.map((c) => ({
        key: c.uuid,
        label: renderPageLabel(c.name || t("Artboards"), ComponentIcon),
      })),
    },
  ].filter((group) => group.children.length > 0);

  const [customWidth, setCustomWidth] = useState(previewWidth);
  const [customHeight, setCustomHeight] = useState(previewHeight);

  const validSize =
    isViewportDimension(customWidth) && isViewportDimension(customHeight);
  const openSizeMenu = (open: boolean) => {
    if (open) {
      setCustomWidth(dimensions?.width || previewWidth);
      setCustomHeight(dimensions?.height || previewHeight);
    }
    setSizeMenuOpen(open);
  };

  const handleViewportChange = (val: PreviewViewportMode) => {
    spawn(
      previewCtx.pushViewport({
        viewport: val,
        width: previewWidth,
        height: previewHeight,
      }),
    );
  };

  const handleCustomSizeApply = () => {
    if (validSize) {
      spawn(
        previewCtx.pushViewport({
          viewport: "custom",
          width: customWidth,
          height: customHeight,
        }),
      );
      setSizeMenuOpen(false);
    }
  };

  const currentScale = scaleMetrics?.scale ?? 1;
  const fitScale = scaleMetrics?.fitScale ?? 1;
  const canToggleScale = viewportMode === "custom" && fitScale < 0.999;
  const triggerLabel =
    viewportMode === "desktop"
      ? t("Responsive")
      : currentScale < 0.999
        ? `${previewWidth} × ${previewHeight} · ${Math.round(currentScale * 100)}%`
        : `${previewWidth} × ${previewHeight}`;

  return (
    <div
      ref={topBarRef}
      className={styles.topBar}
      data-desktop-titlebar={isMacDesktop ? "mac" : undefined}
      onKeyDownCapture={(event) => {
        if (
          event.key === "Escape" &&
          (sizeMenuOpen || moreOpen || pageMenuOpen)
        ) {
          event.stopPropagation();
          setSizeMenuOpen(false);
          setMoreOpen(false);
          setPageMenuOpen(false);
        }
      }}
    >
      <div ref={leftGroupRef} className={styles.leftGroup}>
        <div
          className={cx(
            styles.section,
            styles.leftSection,
            isMacDesktop && styles.desktopLeftSection,
          )}
        >
          <PreviewBrand className={styles.navigationTrigger} />
          <Dropdown
            trigger={["click"]}
            placement="bottomLeft"
            open={pageMenuOpen}
            onOpenChange={setPageMenuOpen}
            autoFocus
            menu={{
              items: pageMenuItems,
              selectable: true,
              selectedKeys: currentTarget
                ? [currentTarget.uuid]
                : [],
              onClick: ({ key }) => {
                setPageMenuOpen(false);
                const component = previewCtx.studioCtx.site.components.find(
                  (c) => c.uuid === key,
                );
                if (component) {
                  void previewCtx.pushComponent(component);
                }
              },
            }}
            popupRender={(menu) => (
              <Scrollbar
                scrollX={false}
                defer={false}
                className={styles.pageMenu}
                onKeyDownCapture={(event) => {
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    setPageMenuOpen(false);
                  }
                }}
              >
                {menu}
              </Scrollbar>
            )}
          >
            <Button
              type="text"
              className={styles.navigationTrigger}
              aria-label={t("Select component")}
              aria-haspopup="menu"
              aria-expanded={pageMenuOpen}
            >
              {currentTarget &&
                renderPageLabel(
                  currentTarget.name || t("Artboards"),
                  currentTarget.kind === "page"
                    ? PageIcon
                    : ComponentIcon,
                )}
              <DownOutlined style={{ fontSize: 10 }} />
            </Button>
          </Dropdown>
        </div>
        {navigator.userAgent.includes("PlasmicDesktop/") && (
          <span data-desktop-update-slot="header" />
        )}
      </div>

      <div ref={centerSectionRef} className={cx(styles.section, styles.centerSection)}>
        <Popover
          open={sizeMenuOpen}
          onOpenChange={openSizeMenu}
          trigger="click"
          placement="bottomLeft"
          content={
            <div className={styles.sizeMenu}>
              <Button
                type="text"
                block
                className={`${styles.sizeOption} ${!viewportPinned ? styles.selectedSize : ""}`}
                onClick={() => {
                  spawn(previewCtx.followPageViewport());
                  setSizeMenuOpen(false);
                }}
              >
                <span className={styles.check} aria-hidden="true">
                  {!viewportPinned && <CheckOutlined />}
                </span>
                <span className={styles.sizeOptionLabel}>
                  <span>{t("Follow page")}</span>
                </span>
              </Button>
              <Button
                type="text"
                block
                className={`${styles.sizeOption} ${viewportPinned && viewportMode === "desktop" ? styles.selectedSize : ""}`}
                onClick={() => {
                  handleViewportChange("desktop");
                  setSizeMenuOpen(false);
                }}
              >
                <span className={styles.check} aria-hidden="true">
                  {viewportPinned && viewportMode === "desktop" && (
                    <CheckOutlined />
                  )}
                </span>
                <span className={styles.sizeOptionLabel}>
                  <span>{t("Responsive window")}</span>
                  {viewportMode === "desktop" && dimensions && (
                    <span className={styles.sizeOptionMeta}>
                      {dimensions.width} × {dimensions.height}
                    </span>
                  )}
                </span>
              </Button>
              <div className={styles.divider} />
              {[
                [1440, 900],
                [1280, 720],
                [768, 1024],
                [390, 844],
                [375, 812],
              ].map(([width, height]) => {
                const selected =
                  viewportPinned &&
                  viewportMode === "custom" &&
                  previewWidth === width &&
                  previewHeight === height;
                return (
                  <Button
                    key={`${width}-${height}`}
                    type="text"
                    block
                    className={`${styles.sizeOption} ${selected ? styles.selectedSize : ""}`}
                    onClick={() => {
                      spawn(
                        previewCtx.pushViewport({
                          viewport: "custom",
                          width,
                          height,
                        }),
                      );
                      setSizeMenuOpen(false);
                    }}
                  >
                    <span className={styles.check} aria-hidden="true">
                      {selected && <CheckOutlined />}
                    </span>
                    {width} × {height}
                  </Button>
                );
              })}
              {canToggleScale && (
                <>
                  <div className={styles.divider} />
                  <div className={styles.scaleRow}>
                    <span className={styles.customLabel}>{t("View scale")}</span>
                    <Segmented<PreviewScaleMode>
                      size="small"
                      value={scaleMode}
                      options={[
                        {
                          value: "fit",
                          label: `${t("Fit to window")} (${Math.round(fitScale * 100)}%)`,
                        },
                        { value: "actual", label: "100%" },
                      ]}
                      onChange={(value) => {
                        previewCtx.setScaleMode(value);
                      }}
                    />
                  </div>
                </>
              )}
              <div className={styles.divider} />
              <div className={styles.customLabel}>{t("Custom")}</div>
              <form
                className={styles.customSizeInputs}
                onSubmit={(event) => {
                  event.preventDefault();
                  handleCustomSizeApply();
                }}
              >
                <label>
                  {t("Width")}
                  <InputNumber
                    aria-label={t("Preview width")}
                    value={customWidth}
                    onChange={(v) => setCustomWidth(v ?? 0)}
                    min={MIN_VIEWPORT_DIMENSION}
                    max={MAX_VIEWPORT_DIMENSION}
                    step={1}
                  />
                </label>
                <label>
                  {t("Height")}
                  <InputNumber
                    aria-label={t("Preview height")}
                    value={customHeight}
                    onChange={(v) => setCustomHeight(v ?? 0)}
                    min={MIN_VIEWPORT_DIMENSION}
                    max={MAX_VIEWPORT_DIMENSION}
                    step={1}
                  />
                </label>
                <Button
                  type="primary"
                  htmlType="submit"
                  disabled={!validSize}
                  autoInsertSpace={false}
                >
                  {t("Apply")}
                </Button>
              </form>
            </div>
          }
        >
          <Button
            aria-label={t("Preview viewport")}
            aria-expanded={sizeMenuOpen}
          >
            {triggerLabel}
            <DownOutlined />
          </Button>
        </Popover>
      </div>

      <div ref={rightGroupRef} className={styles.rightGroup}>
        <div className={cx(styles.section, styles.rightSection)}>
          <Tooltip title={t("Back")}>
            <Button type="text" aria-label={t("Back")} icon={<ArrowLeftOutlined />}
              disabled={!canGoBack} onClick={() => spawn(previewCtx.goBack())} />
          </Tooltip>
          <Tooltip title={t("Forward")}>
            <Button type="text" aria-label={t("Forward")} icon={<ArrowRightOutlined />}
              disabled={!canGoForward} onClick={() => spawn(previewCtx.goForward())} />
          </Tooltip>
          <Tooltip title={t("Refresh")}>
            <Button type="text" aria-label={t("Refresh")} icon={<ReloadOutlined />}
              onClick={() => previewCtx.refresh()} />
          </Tooltip>
          {hasVariants && (
            <Popover
              open={moreOpen}
              onOpenChange={setMoreOpen}
              trigger="click"
              placement="bottomRight"
              content={
                <div className={styles.moreMenuContent}>
                  <>
                    <span>{t("Variants")}</span>
                    <VariantsComboSelect />
                  </>
                </div>
              }
            >
              <Tooltip title={t("More")}>
                <Button aria-label={t("More")} icon={<EllipsisOutlined />} />
              </Tooltip>
            </Popover>
          )}
          <Tooltip
            title={t("{part1} · Esc", {
              part1: String(t("Exit preview")),
            })}
          >
            <Button
              type="text"
              aria-label={t("Exit preview")}
              icon={<CloseOutlined />}
              onClick={() => spawn(previewCtx.stopLiveMode())}
            />
          </Tooltip>
        </div>
      </div>
    </div>
  );
}

function PreviewBrand({ className }: { className: string }) {
  const studioCtx = useStudioCtx();
  const brand = useStore(studioCtx.uiEnvironment.store, (state) => state.brand);
  const showBranching = useStore(studioCtx.uiEnvironment.store, (state) => state.showBranching);
  return <>
    <BrandLink brand={brand} />
    {showBranching && <BranchSwitcher className={className} />}
  </>;
}
