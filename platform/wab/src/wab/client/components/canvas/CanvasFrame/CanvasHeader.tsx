import { useCanvasHeaderInputs } from "@/wab/client/components/canvas/CanvasFrame/canvas-header-inputs";
import { useFrameWidth } from "@/wab/client/studio-ctx/frame-width";
import { useStudioRenderPolicy } from "@/wab/client/studio-ctx/studio-render-policy";
import { useStudioArena, useViewEntryForFrame } from "@/wab/client/studio-ctx/arena-state";
import { useFocusedContentFrame, useFocusedViewCtx, useStudioSelection, useViewSelection } from "@/wab/client/studio-ctx/selection-state";
import { useShallow } from "zustand/react/shallow";
import { maybeShowContextMenu } from "@/wab/client/components/ContextMenu";
import {
  StyleVariantEditor,
  VariantLabel,
  makeCanvasVariantContextMenu,
} from "@/wab/client/components/VariantControls";
import { CanvasConfigButton } from "@/wab/client/components/canvas/CanvasFrame/CanvasConfigButton";
import styles from "@/wab/client/components/canvas/CanvasFrame/CanvasHeader.module.scss";
import { EditableNodeLabel } from "@/wab/client/components/canvas/EditableNodeLabel";
import { EditableLabelHandles } from "@/wab/client/components/widgets/EditableLabel";
import { Icon } from "@/wab/client/components/widgets/Icon";
import { TriggerTarget } from "@/wab/client/components/widgets/TriggerAnchor";
import { useStudioCtx } from "@/wab/client/contexts/StudioContexts";
import {
  useScaledElementRef,
  useZoomStyledRef,
} from "@/wab/client/hooks/useScaledElementRef";
import ComponentIcon from "@/wab/client/plasmic/plasmic_kit/PlasmicIcon__Component";
import PageIcon from "@/wab/client/plasmic/plasmic_kit_design_system/icons/PlasmicIcon__Page";
import { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import { MaybeWrap } from "@/wab/commons/components/ReactUtil";
import {
  AnyArena,
  isComponentArena,
  isMixedArena,
  isPageArena,
} from "@/wab/shared/Arenas";
import {
  StyleVariant,
  isStyleOrCodeComponentVariant,
} from "@/wab/shared/Variants";
import {
  ArenaFrame,
  Component,
  Variant,
  isKnownTplTag,
} from "@/wab/shared/model/classes";
import { Popover, Tooltip } from "antd";
import cn from "classnames";
import * as React from "react";
import { useLayoutEffect, useRef, useState } from "react";

export const CanvasHeader = React.memo(function CanvasHeader(props: {
  studioCtx: StudioCtx;
  arena: AnyArena;
  frame: ArenaFrame;
}) {
  const { studioCtx, frame, arena } = props;
  const [selectedFrames, selectedView] = useStudioSelection(studioCtx, useShallow((state) => [state.frames, state.view] as const));
  useViewSelection(selectedView, useShallow((state) => [state.targets, state.tpls, state.part]));
  const interactive = useStudioRenderPolicy(studioCtx, (state) => state.interactive);
  const focusedMode = useStudioArena(studioCtx, (state) => state.focusedMode);
  const width = useFrameWidth(studioCtx, frame);
  const focusedContentFrame = useFocusedContentFrame(studioCtx);
  const isFocused =
    selectedFrames.some((selected) => selected.uid === frame.uid) ||
    focusedContentFrame === frame;
  const isFocusedFrame = selectedView?.arenaFrame() === frame;
  const shouldShowFrameConfigButton =
    !studioCtx.isPublishedTemplate &&
    !focusedMode && (!isComponentArena(arena) || isFocusedFrame);

  const rootRef = useScaledElementRef<HTMLDivElement>();
  const titleRef = useRef<HTMLSpanElement>(null);

  const [contentIsCollapsed, setContentIsCollapsed] = useState(false);
  const [forceTooltipOpen, setForceTooltipOpen] = useState(false);
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const computeIsCollapsed = React.useCallback(() => {
    const rootCollapsed = Boolean(
      rootRef.current &&
        rootRef.current.offsetWidth < rootRef.current.scrollWidth,
    );
    const titleCollapsed = Boolean(
      titleRef.current &&
        titleRef.current.offsetWidth < titleRef.current.scrollWidth,
    );
    return rootCollapsed || titleCollapsed;
  }, [rootRef]);

  const measureCollapsed = React.useCallback(() => {
    const next = computeIsCollapsed();
    setContentIsCollapsed((prev) => (prev === next ? prev : next));
    return next;
  }, [computeIsCollapsed]);

  const handleLabelMouseEnter = React.useCallback(() => {
    const wasCollapsed = contentIsCollapsed;
    const next = measureCollapsed();
    if (next && !wasCollapsed) {
      setForceTooltipOpen(true);
    }
  }, [contentIsCollapsed, measureCollapsed]);

  const handleLabelMouseLeave = React.useCallback(() => {
    setForceTooltipOpen(false);
  }, []);

  const showTooltip =
    !isEditingTitle && selectedView?.arenaFrame() !== frame && contentIsCollapsed;

  useLayoutEffect(() => {
    if (!showTooltip && forceTooltipOpen) {
      setForceTooltipOpen(false);
    }
  }, [showTooltip, forceTooltipOpen]);

  const maxWidthStyle = React.useCallback(
    (zoom: number) => ({
      maxWidth: isEditingTitle ? "none" : `${Math.max(0, width * zoom)}px`,
    }),
    [width, isEditingTitle],
  );
  useZoomStyledRef(maxWidthStyle, rootRef);

  useLayoutEffect(() => {
    measureCollapsed();
  }, [measureCollapsed, width, frame.name, frame.container.component.name, isEditingTitle]);

  return (
    <>
      <div
        ref={rootRef}
        className={cn(
          "CanvasFrame__Label flex flex-vcenter",
          {
            "CanvasFrame__Label--focused": isFocused,
          },
        )}
        data-canvas-artboard-uid={frame.uid}
        onPointerDown={handleLabelMouseLeave}
      >
        <CanvasHeaderContent
          showTooltip={showTooltip}
          forceTooltipOpen={showTooltip && forceTooltipOpen}
          onLabelMouseEnter={handleLabelMouseEnter}
          onLabelMouseLeave={handleLabelMouseLeave}
          onEditingChange={setIsEditingTitle}
          canEditTitle={
            !interactive &&
            !studioCtx.blockChanges &&
            !studioCtx.isPublishedTemplate &&
            !studioCtx.canvasContentEditor
          }
          studioCtx={studioCtx}
          frame={frame}
          arena={arena}
          titleRef={titleRef}
        />
      </div>
      {shouldShowFrameConfigButton && (
        <CanvasConfigButton showDims studioCtx={studioCtx} frame={frame} />
      )}
    </>
  );
});

const CanvasHeaderContent = React.memo(function CanvasHeaderContent(props: {
  studioCtx: StudioCtx;
  frame: ArenaFrame;
  arena: AnyArena;
  showTooltip: boolean;
  forceTooltipOpen: boolean;
  onLabelMouseEnter: () => void;
  onLabelMouseLeave: () => void;
  onEditingChange: (editing: boolean) => void;
  canEditTitle: boolean;
  titleRef: React.RefObject<HTMLSpanElement | null>;
}) {
  const {
    studioCtx,
    frame,
    arena,
    showTooltip,
    forceTooltipOpen,
    onLabelMouseEnter,
    onLabelMouseLeave,
    onEditingChange,
    canEditTitle,
    titleRef,
  } = props;
  const arenaKind = useStudioArena(studioCtx, (state) => state.kind);
  const frameViewCtx = useViewEntryForFrame(studioCtx, frame)?.view;
  const vc = useFocusedViewCtx(studioCtx);
  const focusedTplRef = useViewSelection(vc, (state) => state.tpls[0]);
  const focusedTpl = vc && focusedTplRef ? studioCtx.modelSnapshots.resolve(focusedTplRef) : undefined;
  const header = useCanvasHeaderInputs(studioCtx, frame, isKnownTplTag(focusedTpl) ? focusedTpl : undefined, isPageArena(arena));
  if (!header) { return null; }

  const arenaFrameNameLabel = header.frameName;
  const displayVariants = header.displayVariants
    .map((it) => it.displayName)
    .join(" + ");

  const componentIcon = (
    <Icon
      icon={header.pageComponent ? PageIcon : ComponentIcon}
      className="flex-no-shrink dimdimfg mr-xsm"
    />
  );

  return (
    <MaybeWrap
      cond={showTooltip}
      wrapper={(children) => (
        <Tooltip
          placement={"topLeft"}
          open={forceTooltipOpen ? true : undefined}
          title={
            <div>
              {arenaKind === "mixed" && (
                <>
                  {componentIcon} {arenaFrameNameLabel}
                </>
              )}
              {displayVariants && (
                <div
                  className={
                    arenaKind === "mixed"
                      ? styles.tooltipVariantsContainer
                      : undefined
                  }
                >
                  {displayVariants}
                </div>
              )}
            </div>
          }
        >
          <TriggerTarget>{children}</TriggerTarget>
        </Tooltip>
      )}
    >
      <div
        className={styles.labelContent}
        onMouseEnter={onLabelMouseEnter}
        onMouseLeave={onLabelMouseLeave}
      >
        {isMixedArena(arena) && (
          <EditableNodeLabel
            studioCtx={studioCtx}
            viewCtx={frameViewCtx}
            nameable={frame}
            displayName={arenaFrameNameLabel}
            titleClassName={cn("mr-ch", styles.title)}
            titleRef={titleRef}
            canEdit={canEditTitle}
            onEditingChange={onEditingChange}
          />
        )}
        <CanvasVariantsDesc
          studioCtx={studioCtx}
          frame={frame}
          isPageArena={isPageArena(arena)}
        />
      </div>
    </MaybeWrap>
  );
});

export const VariantName = React.memo(function VariantName_({
  variant,
  isSelected,
  component,
}: {
  isSelected: boolean;
  variant: Variant;
  component: Component;
}) {
  const studioCtx = useStudioCtx();
  const variantLabelRef = useRef<EditableLabelHandles>(null);
  const [showStyleVariantEditor, setShowStyleVariantEditor] = useState(false);

  return (
    <span
      key={variant.uuid}
      className="CanvasFrame__Label__variant"
      onContextMenu={(e: any) => {
        e.preventDefault();
        maybeShowContextMenu(
          e,
          makeCanvasVariantContextMenu({
            studioCtx,
            variant,
            component,
            onRequestEditing: () => {
              if (isStyleOrCodeComponentVariant(variant)) {
                setShowStyleVariantEditor(true);
              } else {
                variantLabelRef.current?.setEditing(true);
              }
            },
          }),
        );
      }}
    >
      <MaybeWrap
        cond={isStyleOrCodeComponentVariant(variant)}
        wrapper={(children) => (
          <Popover
            placement="left"
            motion={{ motionName: "" }}
            destroyOnHidden
            open={showStyleVariantEditor}
            content={() => (
              <StyleVariantEditor
                variant={variant as StyleVariant}
                component={component}
                onDismiss={() => setShowStyleVariantEditor(false)}
              />
            )}
          >
            <TriggerTarget>{children}</TriggerTarget>
          </Popover>
        )}
      >
        <VariantLabel
          ref={variantLabelRef}
          doubleClickToEdit // Single-click to edit is disabled
          variant={variant}
          isRecording={isSelected}
        />
      </MaybeWrap>
    </span>
  );
});

export const CanvasVariantsDesc = React.memo(function CanvasVariantsDesc(props: {
  studioCtx: StudioCtx;
  frame: ArenaFrame;
  isPageArena?: boolean;
}) {
  const { studioCtx, frame } = props;
  const vc = useViewEntryForFrame(studioCtx, frame)?.view;
  const focusedTplRef = useViewSelection(vc, (state) => state.tpls[0]);
  const focusedTpl = vc && focusedTplRef ? studioCtx.modelSnapshots.resolve(focusedTplRef) : undefined;
  const header = useCanvasHeaderInputs(studioCtx, frame, isKnownTplTag(focusedTpl) ? focusedTpl : undefined, props.isPageArena);
  const focusedViewCtx = useFocusedViewCtx(studioCtx);
  if (!header) { return null; }

  if (frame === focusedViewCtx?.arenaFrame()) {
    // Variants description in the recording panel instead
    return null;
  }

  return (
    <div className="inline-flex flex-fill">
      {studioCtx.isPublishedTemplate ? header.displayVariants.map(({ variant, displayName }) => (
        <span key={variant.uuid} className="CanvasFrame__Label__variant">
          {displayName}
        </span>
      )) : header.displayVariants.map((displayVariant) => (
        <VariantName
          key={displayVariant.variant.uuid}
          {...displayVariant}
          component={header.component}
        />
      ))}
    </div>
  );
});
