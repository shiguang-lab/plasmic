import styles from "@/wab/client/components/sidebar-tabs/frame-tab.module.less";
import { useFrameHeight } from "@/wab/client/studio-ctx/frame-heights";
import { useFrameWidth } from "@/wab/client/studio-ctx/frame-width";
import { useViewVariants } from "@/wab/client/studio-ctx/variant-state";
import { useShallow } from "zustand/react/shallow";
import { makeFrameSizeMenu } from "@/wab/client/components/menus/FrameSizeMenu";
import { SidebarModalProvider } from "@/wab/client/components/sidebar/SidebarModal";
import { LabeledItemRow } from "@/wab/client/components/sidebar/sidebar-helpers";
import { ColorButton } from "@/wab/client/components/style-controls/ColorButton";
import StyleToggleButton from "@/wab/client/components/style-controls/StyleToggleButton";
import StyleToggleButtonGroup from "@/wab/client/components/style-controls/StyleToggleButtonGroup";
import * as widgets from "@/wab/client/components/widgets";
import { DimTokenSpinner } from "@/wab/client/components/widgets/DimTokenSelector";
import { Icon } from "@/wab/client/components/widgets/Icon";
import { useI18n } from "@/wab/client/i18n";
import { UiLabel, UiText } from "@/wab/client/i18n/UiText";
import CenterAndPadIcon from "@/wab/client/plasmic/plasmic_kit/PlasmicIcon__CenterAndPad";
import FrameStretchIcon from "@/wab/client/plasmic/plasmic_kit/PlasmicIcon__FrameStretch";
import TriangleBottomIcon from "@/wab/client/plasmic/plasmic_kit/PlasmicIcon__TriangleBottom";
import { ViewComponentProps, ViewCtx } from "@/wab/client/studio-ctx/view-ctx";
import { isTokenRef } from "@/wab/commons/StyleToken";
import {
  FrameViewMode,
  getFrameHeight,
  getFrameHeightMode,
  getFrameSizeOwner,
  getFrameWidth,
  getFrameWidthMode,
  isHeightAutoDerived,
  setFrameAuthoredHeight,
  setFrameAuthoredWidth,
  setFrameHeightMode,
  setFrameWidthMode,
} from "@/wab/shared/Arenas";
import { cx } from "@/wab/shared/common";
import { FRAME_CAP } from "@/wab/shared/Labels";
import { ensure, parsePx } from "@/wab/shared/common";
import { isPageComponent, isPageFrame } from "@/wab/shared/core/components";
import { ArenaFrame } from "@/wab/shared/model/classes";
import { frameSizeGroups } from "@/wab/shared/responsiveness";
import { getComponentDefaultSize } from "@/wab/shared/sizingutils";
import { Chroma } from "@/wab/shared/utils/color-utils";
import { Menu, Tooltip } from "antd";
import L from "lodash";
import { useStore } from "zustand";
import { useTargetedStylePanelInputs } from "@/wab/client/studio-ctx/targeted-style-panel-inputs";
import { FrameExportSection } from "@/wab/client/components/sidebar-tabs/ExportSection";
import React from "react";

interface FramePanelProps extends ViewComponentProps {
  frame: ArenaFrame;
}

export const FramePanel = React.memo(function FramePanel(props: FramePanelProps) {
  const { t: uiT } = useI18n();

  const { viewCtx, frame } = props;
  useViewVariants(viewCtx, useShallow((variantState) => [variantState.frames, variantState.global]));

  const inputs = useTargetedStylePanelInputs(viewCtx.studioCtx, { kind: "frame", view: viewCtx, tpl: frame.container.component.tplTree, frame });
  if (!inputs.active) { return null; }
  const component = frame.container.component;

  const defaultSize = getComponentDefaultSize(
    component,
    viewCtx.variantTplMgr().getRootVariantCombo(),
  );
  const isStretchable = defaultSize.width === "stretch";

  return (
    <div className={styles.root}>
      {
        // We don't show the background color config if it is a page component;
        // in this case, the root node should be supplying the background color
        !isPageComponent(component) && (
          <>
            <FrameBgSection viewCtx={viewCtx} />
            <LabeledItemRow label={uiT("View mode")}>
              <StyleToggleButtonGroup
                value={frame.viewMode}
                onChange={async (mode) => {
                  if (!inputs.isCurrent()) { return; }
                  await viewCtx.studioCtx.changeFrameViewMode(frame, mode as "stretch" | "centered");
                }}
                autoWidth
              >
                <StyleToggleButton
                  value={FrameViewMode.Stretch}
                  tooltip={
                    <>
                      <UiText
                        message={
                          "Stretch mode, where content fills entire {part1}. Useful for full-screen designs. {part2}"
                        }
                        values={{
                          part1: <UiLabel text={FRAME_CAP} />,
                          part2: !isStretchable && (
                            <strong>
                              <UiText
                                message={
                                  "Will also set your root width to {part1}!"
                                }
                                values={{
                                  part1: (
                                    <code>
                                      <UiText message={"stretch"} />
                                    </code>
                                  ),
                                }}
                              />
                            </strong>
                          ),
                        }}
                      />
                    </>
                  }
                >
                  <Icon icon={FrameStretchIcon} />
                </StyleToggleButton>
                <StyleToggleButton
                  value={FrameViewMode.Centered}
                  tooltip={
                    <>
                      <UiText
                        message={
                          "Centered mode, where content is centered in {part1}. Useful for reusable components like buttons."
                        }
                        values={{ part1: <UiLabel text={FRAME_CAP} /> }}
                      />
                    </>
                  }
                >
                  <Icon icon={CenterAndPadIcon} />
                </StyleToggleButton>
              </StyleToggleButtonGroup>
            </LabeledItemRow>
          </>
        )
      }
      <FrameSizeSection frame={frame} viewCtx={viewCtx} />
      <FrameExportSection studioCtx={viewCtx.studioCtx} frames={[frame]} />
    </div>
  );
});

const FrameBgSection = React.memo(function FrameBgSection(props: {
  viewCtx: ViewCtx;
}) {
  const { t: uiT } = useI18n();
  const { viewCtx } = props;
  const frame = viewCtx.arenaFrame();
  const models = React.useMemo(() => viewCtx.studioCtx.modelSnapshots, [viewCtx, frame]);
  const bgColor = useStore(models.field(frame, "bgColor"));
  const inputs = { isActive: () => !viewCtx.disposeSignal.aborted && viewCtx.studioCtx.modelSnapshots === models };
  if (!inputs.isActive()) { return null; }

  const handleChange = (color?: string) => {
    viewCtx.change(() => {
      if (!inputs.isActive()) { return; }
      if (
        color &&
        (/transparent/i.test(color) ||
          (!isTokenRef(color) && Chroma(color).alpha() === 0))
      ) {
        // User set to a transparent color
        color = undefined;
      }
      frame.bgColor = color;
    });
  };

  return (
    <SidebarModalProvider>
      <LabeledItemRow
        label={uiT("Background")}
        menu={() => (
          <Menu>
            <Menu.Item onClick={() => handleChange(undefined)}>
              <UiText message={"Clear background color"} />
            </Menu.Item>
          </Menu>
        )}
        definedIndicator={
          bgColor
            ? {
                source: "setNonVariable",
                prop: "background-color",
                value: bgColor,
              }
            : undefined
        }
      >
        <ColorButton
          color={bgColor || ""}
          onChange={(color) => handleChange(color)}
          sc={viewCtx.studioCtx}
          popupTitle={uiT("Artboard background")}
        />
      </LabeledItemRow>
    </SidebarModalProvider>
  );
});

const FrameSizeSection = React.memo(function FrameSizeSection(
  props: FramePanelProps,
) {
  const { t: uiT } = useI18n();
  const { frame, viewCtx } = props;
  const frameHeight = useFrameHeight(viewCtx.studioCtx, frame);
  const frameWidth = useFrameWidth(viewCtx.studioCtx, frame);
  const models = React.useMemo(() => viewCtx.studioCtx.modelSnapshots, [viewCtx, frame]);
  useStore(models.field(frame, "sourceFrame"));
  const sizeOwner = getFrameSizeOwner(frame);
  const width = useStore(models.field(sizeOwner, "width"));
  const height = useStore(models.field(sizeOwner, "height"));
  const widthMode = useStore(models.field(sizeOwner, "widthMode"));
  const heightMode = useStore(models.field(sizeOwner, "heightMode"));
  const isWidthHug = widthMode === "hug";
  const isHeightHug = heightMode === "hug";
  const viewMode = useStore(models.field(frame, "viewMode"));
  useStore(models.field(frame.container.component, "type"));
  const widthRowRef = React.useRef<HTMLDivElement>(null);
  const focusCustomWidth = React.useCallback(() => {
    const input = widthRowRef.current?.querySelector("input");
    if (input instanceof HTMLInputElement) {
      input.focus();
      input.select();
    }
  }, []);
  const inputs = { isActive: () => !viewCtx.disposeSignal.aborted && viewCtx.studioCtx.modelSnapshots === models };
  if (!inputs.isActive()) { return null; }

  const changeSize = (prop: "width" | "height", val: string) => {
    viewCtx.change(() => {
      if (!inputs.isActive()) { return; }
      const parsedValue = parsePx(val);
      viewCtx.studioCtx.changeFrameSize({
        dim: prop,
        frame,
        amount: parsedValue,
      });
      viewCtx.studioCtx.spreadNewFrameSize(frame);
    });
  };

  const toggleSizeMode = (prop: "width" | "height") => {
    viewCtx.change(() => {
      if (!inputs.isActive()) { return; }
      if (prop === "width") {
        if (getFrameWidthMode(frame) === "hug") {
          // Latch the current hug width when turning hug off so the user edits
          // from the size currently shown on canvas instead of snapping back.
          setFrameAuthoredWidth(frame, getFrameWidth(frame));
          setFrameWidthMode(frame, "fixed");
        } else {
          setFrameWidthMode(frame, "hug");
        }
      } else {
        if (getFrameHeightMode(frame) === "hug") {
          setFrameAuthoredHeight(frame, getFrameHeight(frame));
          setFrameHeightMode(frame, "fixed");
        } else {
          setFrameHeightMode(frame, "hug");
        }
      }
      viewCtx.studioCtx.spreadNewFrameSize(frame);
    });
  };

  return (
    <>
      {viewMode === FrameViewMode.Stretch && (
        <LabeledItemRow label={uiT("Presets")}>
          <widgets.IFrameAwareDropdownMenu
            menu={() =>
              makeFrameSizeMenu({
                studioCtx: viewCtx.studioCtx,
                onClick: (size) =>
                  viewCtx.change(() => {
                    if (!inputs.isActive()) { return; }
                    setFrameWidthMode(frame, "fixed");
                    setFrameHeightMode(frame, "fixed");
                    viewCtx.studioCtx.changeFrameSize({
                      frame,
                      dim: "width",
                      amount: size.width,
                    });
                    viewCtx.studioCtx.changeFrameSize({
                      frame,
                      dim: "height",
                      amount: size.height,
                    });

                    viewCtx.studioCtx.spreadNewFrameSize(frame);
                  }),
                onSelectCustom: focusCustomWidth,
              })
            }
          >
            <button
              data-test-id="artboard-device-dropdown"
              className="right-panel-input-background select-dropdown__button flex-fill"
            >
              <div className="select-dropdown__container">
                <span className="select-dropdown__selected">
                  {(() => {
                    if (isWidthHug || isHeightHug) {
                      return uiT("Custom");
                    }
                    const curSize = L.flatten(
                      frameSizeGroups.map((g) => g.sizes),
                    ).find(
                      (size) =>
                        size.width === width &&
                        size.height === height,
                    );
                    if (!curSize) {
                      return uiT("Custom");
                    } else {
                      return curSize.name;
                    }
                  })()}
                </span>
                <Icon icon={TriangleBottomIcon} className="dimfg" />
              </div>
            </button>
          </widgets.IFrameAwareDropdownMenu>
        </LabeledItemRow>
      )}
      <div ref={widthRowRef}>
        <LabeledItemRow label={uiT("Width")}>
          <div className={styles.sizeControl}>
            <div className={styles.sizeInput}>
              <DimTokenSpinner
                data-test-id="artboard-size-width"
                allowedUnits={["px"]}
                value={`${isWidthHug ? frameWidth : width}px`}
                noClear
                disabled={isWidthHug}
                onChange={(val) => changeSize("width", ensure(val, "noClear"))}
                allowFunctions={false}
              />
            </div>
            <Tooltip title={isWidthHug ? uiT("Fixed size") : uiT("Hug content")}>
              <button
                type="button"
                data-test-id="artboard-width-mode-toggle"
                aria-pressed={isWidthHug}
                className={cx(styles.modeToggle, isWidthHug && styles.modeToggleActive)}
                onClick={() => toggleSizeMode("width")}
              >
                {uiT("Hug")}
              </button>
            </Tooltip>
          </div>
        </LabeledItemRow>
      </div>
      <LabeledItemRow label={uiT("Height")}>
        <div className={styles.sizeControl}>
          <div className={styles.sizeInput}>
            <DimTokenSpinner
              data-test-id="artboard-size-height"
              allowedUnits={["px"]}
              value={`${isHeightHug ? frameHeight : height}px`}
              noClear
              disabled={isHeightHug}
              onChange={(val) => changeSize("height", ensure(val, "noClear"))}
              allowFunctions={false}
            />
          </div>
          <Tooltip title={isHeightHug ? uiT("Fixed size") : uiT("Hug content")}>
            <button
              type="button"
              data-test-id="artboard-height-mode-toggle"
              aria-pressed={isHeightHug}
              className={cx(styles.modeToggle, isHeightHug && styles.modeToggleActive)}
              onClick={() => toggleSizeMode("height")}
            >
              {uiT("Hug")}
            </button>
          </Tooltip>
        </div>
      </LabeledItemRow>
      {!isHeightHug && isHeightAutoDerived(frame) && (
        <LabeledItemRow label={uiT("Content Height")}>
          <DimTokenSpinner
            data-test-id="artboard-size-content-height"
            allowedUnits={["px"]}
            value={`${frameHeight}px`}
            noClear
            onChange={() => {
              /* this should never be invoked */
            }}
            disabled
            tooltipPlacement={"bottom"}
            tooltip={
              isPageFrame(frame)
                ? uiT(
                    "Page height grows based on content. This value is automatically computed.",
                  )
                : uiT(
                    "In stretch mode, component height grows based on content. This value is automatically computed.",
                  )
            }
            allowFunctions={false}
          />
        </LabeledItemRow>
      )}
    </>
  );
});
