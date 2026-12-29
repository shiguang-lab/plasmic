import styles from "@/wab/client/components/sidebar-tabs/ExportSection.module.scss";
import {
  ExportTarget,
  buildFrameExportTargets,
  buildLayerExportItems,
  buildTplExportTargets,
  isLayerExportAvailable,
  localExportSettingsStore,
  nextDefaultExportSetting,
  openBatchExportDialog,
  resolveSharedExportSettings,
  runLayerExport,
  runTargetsExport,
  saveExportSettingsOnTargets,
} from "@/wab/client/components/sidebar-tabs/export-helpers";
import { SidebarSection } from "@/wab/client/components/sidebar/SidebarSection";
import { useI18n } from "@/wab/client/i18n";
import { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import { ViewCtx } from "@/wab/client/studio-ctx/view-ctx";
import { spawn } from "@/wab/shared/common";
import {
  EXPORT_FORMATS,
  EXPORT_QUALITY_VALUES,
  EXPORT_SCALE_PRESETS,
  defaultExportSuffix,
  defaultQualityForFormat,
  estimateExportDimensions,
  formatConstraint,
  formatShowsIgnoreOverlapping,
  formatShowsImageResampling,
  formatShowsQuality,
  formatShowsSvgOptions,
  parseConstraintInput,
  qualityToPreset,
  type ExportColorProfile,
  type ExportFormat,
  type ExportImageResampling,
  type ExportQualityPreset,
  type ExportSetting,
} from "@/wab/shared/export-settings";
import { ArenaFrame, TplNode } from "@/wab/shared/model/classes";
import {
  CloseOutlined,
  EllipsisOutlined,
  MinusOutlined,
  PlusOutlined,
} from "@ant-design/icons";

function ChevronDownSvg({
  style,
}: {
  style?: React.CSSProperties;
}) {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      style={style}
    >
      <path d="M4.5 6.5L8 10l3.5-3.5" />
    </svg>
  );
}
import {
  AutoComplete,
  Button,
  Checkbox,
  Input,
  Popover,
  Select,
  Tooltip,
} from "antd";
import * as React from "react";
import { useStore } from "zustand";

interface ExportSectionBodyProps {
  studioCtx: StudioCtx;
  targets: ExportTarget[];
  revisionKey: string;
  noBorder?: boolean;
}

const SCALE_OPTIONS = EXPORT_SCALE_PRESETS.map((scale) => ({
  value: `${scale}x`,
  label: `${scale}x`,
}));

export const ExportSectionBody = React.memo(function ExportSectionBody({
  studioCtx,
  targets,
  revisionKey,
  noBorder,
}: ExportSectionBodyProps) {
  const { t } = useI18n();
  const [exporting, setExporting] = React.useState(false);
  const [previewOpen, setPreviewOpen] = React.useState(false);
  const [previewUrl, setPreviewUrl] = React.useState<string>();
  const [previewError, setPreviewError] = React.useState<string>();
  const [previewLoading, setPreviewLoading] = React.useState(false);

  const canEditProject = useStore(
    studioCtx.uiEnvironment.store,
    (state) => state.canEditProject,
  );
  const canPersist =
    canEditProject && !studioCtx.isPublishedTemplate && !studioCtx.blockChanges;

  const { settings, mixed } = React.useMemo(
    () => resolveSharedExportSettings(targets),
    [targets],
  );
  const singleTarget = targets.length === 1 ? targets[0] : undefined;
  const anySupportsSvg = targets.some((target) => target.supportsSvg);
  const exportReady = isLayerExportAvailable(studioCtx);
  const firstSetting = settings[0];
  const previewKey = singleTarget
    ? JSON.stringify([
        singleTarget.key,
        firstSetting?.format ?? "png",
        firstSetting?.colorProfile ?? "same",
        firstSetting?.imageResampling ?? "detailed",
        firstSetting?.contentsOnly ?? true,
        firstSetting?.includeBoundingBox ?? false,
        firstSetting?.svgIdAttribute ?? false,
        firstSetting?.svgOutlineText ?? true,
        firstSetting?.backgroundColor ?? null,
        firstSetting?.quality ?? 90,
        singleTarget.width,
        singleTarget.height,
        singleTarget.svgSource ?? null,
      ])
    : "";
  const previewTargetRef = React.useRef<{
    target: ExportTarget | undefined;
    setting: ExportSetting | undefined;
  }>({ target: singleTarget, setting: firstSetting });
  React.useLayoutEffect(() => {
    previewTargetRef.current = { target: singleTarget, setting: firstSetting };
  });

  React.useEffect(() => {
    if (!previewOpen || !exportReady || !previewKey) {
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      const { target, setting } = previewTargetRef.current;
      if (!target || cancelled) {
        return;
      }
      const [item] = buildLayerExportItems(
        [target],
        setting ? [setting] : undefined,
      );
      if (!item) {
        return;
      }
      setPreviewLoading(true);
      setPreviewError(undefined);
      runLayerExport(studioCtx, { mode: "preview", items: [item] }).then(
        (res) => {
          if (cancelled) {
            return;
          }
          if (res.ok && res.dataUrl) {
            setPreviewUrl(res.dataUrl);
          } else {
            setPreviewUrl(undefined);
            setPreviewError(res.error || t("Preview unavailable"));
          }
          setPreviewLoading(false);
        },
        (error) => {
          if (cancelled) {
            return;
          }
          setPreviewUrl(undefined);
          setPreviewError(error instanceof Error ? error.message : String(error));
          setPreviewLoading(false);
        },
      );
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [exportReady, previewKey, previewOpen, studioCtx, t]);

  const handleAdd = () => {
    if (!canPersist) {
      openBatchExportDialog(targets);
      return;
    }
    spawn(
      saveExportSettingsOnTargets(studioCtx, targets, (current) => [
        ...current,
        nextDefaultExportSetting(mixed ? [] : current),
      ]),
    );
  };

  const handleUpdate = (index: number, patch: Partial<ExportSetting>) => {
    if (!canPersist) {
      return;
    }
    spawn(
      saveExportSettingsOnTargets(studioCtx, targets, (current) => {
        if (!current[index]) {
          return current;
        }
        const next = [...current];
        const updated = { ...next[index], ...patch };
        next[index] = updated;
        return next;
      }),
    );
  };

  const handleRemove = (index: number) => {
    if (!canPersist) {
      return;
    }
    spawn(
      saveExportSettingsOnTargets(studioCtx, targets, (current) =>
        current.filter((_, idx) => idx !== index),
      ),
    );
  };

  const handleExport = async () => {
    if (!targets.length || exporting) {
      return;
    }
    if (!exportReady) {
      openBatchExportDialog(targets);
      return;
    }
    setExporting(true);
    await runTargetsExport(studioCtx, targets).finally(() =>
      setExporting(false),
    );
  };

  if (!targets.length) {
    return null;
  }

  const primaryLabel =
    targets.length > 1
      ? targets[0].kind === "frame"
        ? t("Export {count} artboards", { count: targets.length })
        : t("Export {count} layers", { count: targets.length })
      : t("Export {name}", { name: targets[0].name });

  return (
    <SidebarSection
      noBorder={noBorder}
      title={t("Export")}
      controls={
        <div className={styles.headerActions}>
          <Tooltip title={t("Add export setting")}>
            <button
              type="button"
              className={styles.iconBtn}
              aria-label={t("Add export setting")}
              onClick={(e) => {
                e.stopPropagation();
                handleAdd();
              }}
            >
              <PlusOutlined />
            </button>
          </Tooltip>
        </div>
      }
    >
      <div
        className={styles.root}
        data-test-id="export-section"
        data-revision={revisionKey}
      >
        {mixed && (
          <div className={styles.mixedNote}>
            {t("Mixed export settings. Click + to apply a new preset to all selected layers.")}
          </div>
        )}
        {!mixed && settings.length > 0 && (
          <div className={styles.rowList}>
            {settings.map((setting, index) => (
              <ExportPresetRow
                key={setting.id}
                setting={setting}
                disabled={!canPersist}
                baseWidth={singleTarget?.width ?? 100}
                baseHeight={singleTarget?.height ?? 100}
                allowSvg={singleTarget ? singleTarget.supportsSvg : anySupportsSvg}
                onChange={(patch) => handleUpdate(index, patch)}
                onRemove={() => handleRemove(index)}
              />
            ))}
          </div>
        )}
        {(settings.length > 0 || mixed || targets.length > 1) && (
          <div className={styles.actions}>
            <Button
              className={styles.exportBtn}
              size="small"
              loading={exporting}
              onClick={() => spawn(handleExport())}
            >
              <span className={styles.exportBtnLabel}>{primaryLabel}</span>
            </Button>
          </div>
        )}
        {singleTarget && settings.length > 0 && exportReady && (
          <>
            <button
              type="button"
              className={styles.previewToggle}
              aria-expanded={previewOpen}
              onClick={() => setPreviewOpen((open) => !open)}
            >
              <span className={styles.previewChevron}>
                <ChevronDownSvg
                  style={
                    previewOpen ? undefined : { transform: "rotate(-90deg)" }
                  }
                />
              </span>
              <span>{t("Preview")}</span>
            </button>
            {previewOpen && (
              <div className={styles.previewBox}>
                {previewLoading ? (
                  <span className={styles.previewMessage}>
                    {t("Rendering preview…")}
                  </span>
                ) : previewUrl ? (
                  <img
                    src={previewUrl}
                    alt={singleTarget.name}
                    className={styles.previewImg}
                  />
                ) : (
                  <span className={styles.previewMessage}>
                    {previewError || t("Preview unavailable")}
                  </span>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </SidebarSection>
  );
});

function ExportPresetRow({
  setting,
  disabled,
  baseWidth,
  baseHeight,
  allowSvg,
  onChange,
  onRemove,
}: {
  setting: ExportSetting;
  disabled: boolean;
  baseWidth: number;
  baseHeight: number;
  allowSvg: boolean;
  onChange: (patch: Partial<ExportSetting>) => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const [optionsOpen, setOptionsOpen] = React.useState(false);
  const [sizeText, setSizeText] = React.useState(
    formatConstraint(setting.constraint),
  );
  React.useEffect(() => {
    setSizeText(formatConstraint(setting.constraint));
  }, [setting.constraint]);

  const isFixedScale =
    setting.format === "svg" || setting.format === "pdf";
  const displaySizeText = isFixedScale ? "1x" : sizeText;
  const estimate = estimateExportDimensions(
    isFixedScale ? { type: "scale", value: 1 } : setting.constraint,
    baseWidth,
    baseHeight,
  );

  const handleFormatChange = (format: ExportFormat) => {
    const patch: Partial<ExportSetting> = { format };
    if (formatShowsQuality(format) && !formatShowsQuality(setting.format)) {
      patch.quality = defaultQualityForFormat(format);
    }
    if (format === "svg" || format === "pdf") {
      const prevAuto = defaultExportSuffix(setting.constraint);
      const keepAutoSuffix = setting.suffix === prevAuto;
      const fixedConstraint = { type: "scale" as const, value: 1 };
      onChange({
        ...patch,
        constraint: fixedConstraint,
        ...(keepAutoSuffix
          ? { suffix: defaultExportSuffix(fixedConstraint) }
          : {}),
      });
      setSizeText("1x");
      return;
    }
    onChange(patch);
  };

  const commitSize = (raw: string) => {
    const parsed = parseConstraintInput(raw);
    if (!parsed) {
      setSizeText(formatConstraint(setting.constraint));
      return;
    }
    const prevAuto = defaultExportSuffix(setting.constraint);
    const keepAutoSuffix = setting.suffix === prevAuto;
    onChange({
      constraint: parsed,
      ...(keepAutoSuffix ? { suffix: defaultExportSuffix(parsed) } : {}),
    });
    setSizeText(formatConstraint(parsed));
  };

  const showQuality = formatShowsQuality(setting.format);
  const showImageResampling = formatShowsImageResampling(setting.format);
  const showIgnoreOverlapping = formatShowsIgnoreOverlapping(setting.format);
  const showSvgOptions = formatShowsSvgOptions(setting.format);

  const optionsContent = (
    <div className={styles.optionsPopover}>
      <div className={styles.optionsHeader}>
        <span className={styles.optionsTitle}>{t("Export")}</span>
        <button
          type="button"
          className={styles.optionsCloseBtn}
          aria-label={t("Close")}
          onClick={() => setOptionsOpen(false)}
        >
          <CloseOutlined />
        </button>
      </div>
      <div className={styles.optionsBody}>
        <div className={styles.optionRow}>
          <span className={styles.optionLabel}>{t("Suffix")}</span>
          <div className={styles.optionInputShell}>
            <Input
              size="small"
              variant="borderless"
              className={styles.optionInput}
              disabled={disabled}
              placeholder={t("None")}
              aria-label={t("Filename suffix")}
              value={setting.suffix}
              onChange={(e) => onChange({ suffix: e.target.value })}
            />
          </div>
        </div>
        <div className={styles.optionRow}>
          <span className={styles.optionLabel}>{t("Color profile")}</span>
          <div className={styles.optionSelectShell}>
            <Select<ExportColorProfile>
              size="small"
              variant="borderless"
              className={styles.optionSelect}
              classNames={{ popup: { root: styles.dropdownPopup } }}
              disabled={disabled}
              value={setting.colorProfile}
              aria-label={t("Color profile")}
              suffixIcon={<ChevronDownSvg style={{ opacity: 0.75 }} />}
              onChange={(colorProfile) => onChange({ colorProfile })}
              options={[
                { value: "same", label: t("sRGB (same as file)") },
                { value: "srgb", label: t("sRGB") },
                { value: "display-p3", label: t("Display P3") },
              ]}
            />
          </div>
        </div>
        {showQuality && (
          <div className={styles.optionRow}>
            <span className={styles.optionLabel}>{t("Quality")}</span>
            <div className={styles.optionSelectShell}>
              <Select<ExportQualityPreset>
                size="small"
                variant="borderless"
                className={styles.optionSelect}
                classNames={{ popup: { root: styles.dropdownPopup } }}
                disabled={disabled}
                value={qualityToPreset(setting.quality)}
                aria-label={t("Quality")}
                suffixIcon={<ChevronDownSvg style={{ opacity: 0.75 }} />}
                onChange={(preset) =>
                  onChange({ quality: EXPORT_QUALITY_VALUES[preset] })
                }
                options={[
                  { value: "high", label: t("High") },
                  { value: "medium", label: t("Medium") },
                  { value: "low", label: t("Low") },
                ]}
              />
            </div>
          </div>
        )}
        {showImageResampling && (
          <div className={styles.optionRow}>
            <span className={styles.optionLabel}>{t("Image resampling")}</span>
            <div className={styles.optionSelectShell}>
              <Select<ExportImageResampling>
                size="small"
                variant="borderless"
                className={styles.optionSelect}
                classNames={{ popup: { root: styles.dropdownPopup } }}
                disabled={disabled}
                value={setting.imageResampling}
                aria-label={t("Image resampling")}
                suffixIcon={<ChevronDownSvg style={{ opacity: 0.75 }} />}
                onChange={(imageResampling) => onChange({ imageResampling })}
                options={[
                  { value: "detailed", label: t("Detailed") },
                  { value: "basic", label: t("Basic") },
                ]}
              />
            </div>
          </div>
        )}
        <div className={styles.optionCheckboxes}>
          {showIgnoreOverlapping && (
            <Checkbox
              className={styles.optionCheckbox}
              disabled={disabled}
              checked={setting.contentsOnly}
              onChange={(e) => onChange({ contentsOnly: e.target.checked })}
            >
              {t("Ignore overlapping layers")}
            </Checkbox>
          )}
          <Checkbox
            className={styles.optionCheckbox}
            disabled={disabled}
            checked={setting.includeBoundingBox}
            onChange={(e) => onChange({ includeBoundingBox: e.target.checked })}
          >
            {t("Include bounding box")}
          </Checkbox>
          {showSvgOptions && (
            <Checkbox
              className={styles.optionCheckbox}
              disabled={disabled}
              checked={setting.svgIdAttribute}
              onChange={(e) => onChange({ svgIdAttribute: e.target.checked })}
            >
              {t('Include "id" attribute')}
            </Checkbox>
          )}
          {showSvgOptions && (
            <Checkbox
              className={styles.optionCheckbox}
              disabled={disabled}
              checked={setting.svgOutlineText}
              onChange={(e) => onChange({ svgOutlineText: e.target.checked })}
            >
              {t("Outline text")}
            </Checkbox>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div>
      <div className={styles.row}>
        <div className={styles.controlShell}>
          <AutoComplete
            size="small"
            className={styles.scaleInput}
            classNames={{ popup: { root: styles.dropdownPopup } }}
            disabled={disabled || isFixedScale}
            options={SCALE_OPTIONS}
            value={displaySizeText}
            onChange={(val) => {
              if (!isFixedScale) {
                setSizeText(val);
              }
            }}
            onSelect={(val) => {
              if (!isFixedScale) {
                commitSize(val);
              }
            }}
            onBlur={() => {
              if (!isFixedScale) {
                commitSize(sizeText);
              }
            }}
            onKeyDown={(e) => {
              if (!isFixedScale && e.key === "Enter") {
                commitSize(sizeText);
              }
            }}
          >
            <Input
              size="small"
              variant="borderless"
              disabled={disabled || isFixedScale}
              suffix={
                <ChevronDownSvg
                  style={{
                    opacity: disabled || isFixedScale ? 0.35 : 0.75,
                  }}
                />
              }
            />
          </AutoComplete>
        </div>
        <div className={styles.controlShell}>
          <Select<ExportFormat>
            size="small"
            variant="borderless"
            className={styles.formatSelect}
            classNames={{ popup: { root: styles.dropdownPopup } }}
            disabled={disabled}
            value={setting.format}
            suffixIcon={<ChevronDownSvg style={{ opacity: 0.75 }} />}
            onChange={handleFormatChange}
            options={EXPORT_FORMATS.map((format) => ({
              value: format,
              label: format === "jpeg" ? "JPG" : format.toUpperCase(),
              disabled: format === "svg" && !allowSvg,
            }))}
          />
        </div>
        <Popover
          trigger="click"
          placement="leftTop"
          arrow={false}
          open={optionsOpen}
          onOpenChange={setOptionsOpen}
          classNames={{ root: styles.optionsPopoverRoot }}
          styles={{
            container: { padding: 0, borderRadius: 10, overflow: "hidden" },
            content: { padding: 0 },
          }}
          content={optionsContent}
        >
          <button
            type="button"
            className={styles.iconBtn}
            aria-label={t("Export options")}
          >
            <EllipsisOutlined />
          </button>
        </Popover>
        <button
          type="button"
          className={styles.iconBtn}
          disabled={disabled}
          aria-label={t("Remove export setting")}
          onClick={onRemove}
        >
          <MinusOutlined />
        </button>
      </div>
      {setting.format !== "svg" && estimate.exceedsLimit && (
        <div className={styles.warningText}>
          {t("Estimated size ({width}×{height}) exceeds export limit", {
            width: estimate.width,
            height: estimate.height,
          })}
        </div>
      )}
    </div>
  );
}

export const TplExportSection = React.memo(function TplExportSection({
  viewCtx,
  tpls,
  noBorder,
}: {
  viewCtx: ViewCtx;
  tpls: readonly TplNode[];
  noBorder?: boolean;
}) {
  const models = viewCtx.studioCtx.modelSnapshots;
  const subscribe = React.useCallback(
    (onStoreChange: () => void) => {
      const unsubs = tpls.map((tpl) =>
        models.field(tpl, "exportSettings").subscribe(onStoreChange),
      );
      return () => {
        for (const unsub of unsubs) {
          unsub();
        }
      };
    },
    [models, tpls],
  );
  const getSnapshot = React.useCallback(
    () => tpls.map((tpl) => tpl.exportSettings ?? "").join("\0"),
    [tpls],
  );
  const modelSnapshot = React.useSyncExternalStore(
    subscribe,
    getSnapshot,
    getSnapshot,
  );
  const localVersion = useStore(
    localExportSettingsStore,
    (state) => state.version,
  );
  const revisionKey = `${localVersion}:${modelSnapshot}`;
  const targets = buildTplExportTargets(viewCtx, tpls, revisionKey);
  return (
    <ExportSectionBody
      studioCtx={viewCtx.studioCtx}
      targets={targets}
      revisionKey={revisionKey}
      noBorder={noBorder}
    />
  );
});

export const FrameExportSection = React.memo(function FrameExportSection({
  studioCtx,
  frames,
  noBorder,
}: {
  studioCtx: StudioCtx;
  frames: readonly ArenaFrame[];
  noBorder?: boolean;
}) {
  const models = studioCtx.modelSnapshots;
  const subscribe = React.useCallback(
    (onStoreChange: () => void) => {
      const unsubs = frames.map((frame) =>
        models.field(frame, "exportSettings").subscribe(onStoreChange),
      );
      return () => {
        for (const unsub of unsubs) {
          unsub();
        }
      };
    },
    [models, frames],
  );
  const getSnapshot = React.useCallback(
    () => frames.map((frame) => frame.exportSettings ?? "").join("\0"),
    [frames],
  );
  const modelSnapshot = React.useSyncExternalStore(
    subscribe,
    getSnapshot,
    getSnapshot,
  );
  const localVersion = useStore(
    localExportSettingsStore,
    (state) => state.version,
  );
  const revisionKey = `${localVersion}:${modelSnapshot}`;
  const targets = buildFrameExportTargets(studioCtx, frames, revisionKey);
  return (
    <ExportSectionBody
      studioCtx={studioCtx}
      targets={targets}
      revisionKey={revisionKey}
      noBorder={noBorder}
    />
  );
});
