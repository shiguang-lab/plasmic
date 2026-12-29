import {
  ExportTarget,
  batchExportDialogStore,
  buildLayerExportItems,
  cancelLayerExportRequest,
  closeBatchExportDialog,
  isLayerExportAvailable,
  runLayerExport,
  runTargetsExport,
  subscribeLayerExportProgressEvents,
} from "@/wab/client/components/sidebar-tabs/export-helpers";
import { useI18n } from "@/wab/client/i18n";
import { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import {
  EXPORT_FORMATS,
  EXPORT_SCALE_PRESETS,
  createDefaultExportSetting,
  defaultExportSuffix,
  estimateExportDimensions,
  formatConstraint,
  formatExportRelativePath,
  parseConstraintInput,
  type ExportFormat,
  type ExportSetting,
  type LayerExportFailure,
} from "@/wab/shared/export-settings";
import { EyeOutlined, MinusOutlined, PlusOutlined } from "@ant-design/icons";
import { Scrollbar } from "@shiguang2/components/esm/scrollbar";
import {
  Alert,
  AutoComplete,
  Button,
  Checkbox,
  Flex,
  Input,
  Modal,
  Popover,
  Progress,
  Select,
  Space,
  Switch,
  Tag,
  Typography,
} from "antd";
import * as React from "react";
import { useStore } from "zustand";

const SCALE_OPTIONS = EXPORT_SCALE_PRESETS.map((scale) => ({
  value: `${scale}x`,
  label: `${scale}x`,
}));

function BatchRowPreview({
  studioCtx,
  target,
  spec,
}: {
  studioCtx: StudioCtx;
  target: ExportTarget;
  spec: ExportSetting;
}) {
  const { t } = useI18n();
  const [url, setUrl] = React.useState<string>();
  const [error, setError] = React.useState<string>();
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    const [item] = buildLayerExportItems([target], [spec]);
    if (!item) {
      setLoading(false);
      setError(t("Preview unavailable"));
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(undefined);
    runLayerExport(studioCtx, { mode: "preview", items: [item] }).then(
      (res) => {
        if (cancelled) {
          return;
        }
        if (res.ok && res.dataUrl) {
          setUrl(res.dataUrl);
        } else {
          setError(res.error || t("Preview unavailable"));
        }
        setLoading(false);
      },
      (err) => {
        if (cancelled) {
          return;
        }
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [spec, studioCtx, t, target]);

  return (
    <div
      style={{
        width: 220,
        minHeight: 110,
        maxHeight: 200,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 8,
        borderRadius: 6,
        backgroundImage:
          "linear-gradient(45deg, rgba(128,128,128,0.12) 25%, transparent 25%), linear-gradient(-45deg, rgba(128,128,128,0.12) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(128,128,128,0.12) 75%), linear-gradient(-45deg, transparent 75%, rgba(128,128,128,0.12) 75%)",
        backgroundSize: "12px 12px",
        backgroundPosition: "0 0, 0 6px, 6px -6px, -6px 0",
        overflow: "hidden",
      }}
    >
      {loading ? (
        <Typography.Text type="secondary">
          {t("Rendering preview…")}
        </Typography.Text>
      ) : url ? (
        <img
          src={url}
          alt={target.name}
          style={{ maxWidth: "100%", maxHeight: 184, objectFit: "contain" }}
        />
      ) : (
        <Typography.Text type="secondary">
          {error || t("Preview unavailable")}
        </Typography.Text>
      )}
    </div>
  );
}

export const BatchExportDialog = React.memo(function BatchExportDialog({
  studioCtx,
}: {
  studioCtx: StudioCtx;
}) {
  const { t } = useI18n();
  const { open, targets } = useStore(batchExportDialogStore);
  const [checkedKeys, setCheckedKeys] = React.useState<Set<string>>(new Set());
  const [skipNested, setSkipNested] = React.useState(false);
  const [useSavedSpecs, setUseSavedSpecs] = React.useState(true);
  const [sharedSpecs, setSharedSpecs] = React.useState<ExportSetting[]>([]);
  const [zip, setZip] = React.useState(false);
  const [mergePdf, setMergePdf] = React.useState(false);
  const [contentsOnly, setContentsOnly] = React.useState(true);
  const [includeBoundingBox, setIncludeBoundingBox] = React.useState(false);
  const [exporting, setExporting] = React.useState(false);
  const [progress, setProgress] = React.useState<{
    completed: number;
    total: number;
  } | null>(null);
  const [failures, setFailures] = React.useState<LayerExportFailure[]>([]);
  const requestIdRef = React.useRef<string | undefined>(undefined);

  React.useEffect(() => {
    if (!open) {
      return;
    }
    setCheckedKeys(new Set(targets.map((target) => target.key)));
    setSkipNested(false);
    const anySaved = targets.some((target) => target.settings.length > 0);
    setUseSavedSpecs(anySaved);
    setSharedSpecs([
      createDefaultExportSetting({
        format: "png",
        constraint: { type: "scale", value: 2 },
        suffix: defaultExportSuffix({ type: "scale", value: 2 }),
      }),
    ]);
    setZip(false);
    setMergePdf(false);
    setContentsOnly(true);
    setIncludeBoundingBox(false);
    setFailures([]);
    setProgress(null);
    setExporting(false);
  }, [open, targets]);

  React.useEffect(() => {
    if (!open) {
      return;
    }
    return subscribeLayerExportProgressEvents(studioCtx, (next) => {
      if (requestIdRef.current && next.requestId === requestIdRef.current) {
        setProgress({ completed: next.completed, total: next.total });
      }
    });
  }, [open, studioCtx]);

  const activeTargets = React.useMemo(() => {
    return targets.filter((target) => {
      if (!checkedKeys.has(target.key)) {
        return false;
      }
      if (skipNested && target.isNestedChild) {
        return false;
      }
      return true;
    });
  }, [checkedKeys, skipNested, targets]);

  const hasNested = React.useMemo(
    () => targets.some((target) => target.isNestedChild),
    [targets],
  );

  const overrideSpecs = React.useMemo(() => {
    if (useSavedSpecs) {
      return undefined;
    }
    return sharedSpecs.map((spec) => ({
      ...spec,
      contentsOnly,
      includeBoundingBox,
    }));
  }, [contentsOnly, includeBoundingBox, sharedSpecs, useSavedSpecs]);

  const items = React.useMemo(
    () => buildLayerExportItems(activeTargets, overrideSpecs),
    [activeTargets, overrideSpecs],
  );

  const allPdf = items.length > 1 && items.every((item) => item.format === "pdf");
  const exportReady = isLayerExportAvailable(studioCtx);

  const handleClose = () => {
    if (exporting && requestIdRef.current) {
      void cancelLayerExportRequest(studioCtx, requestIdRef.current).catch(
        () => undefined,
      );
    }
    closeBatchExportDialog();
  };

  const handleExport = (retryOnlyFailed = false) => {
    const failedIds = new Set(failures.map((f) => f.id));
    const chosenTargets = retryOnlyFailed
      ? activeTargets.filter((target) =>
          [...failedIds].some((id) => id.startsWith(`${target.key}:`)),
        )
      : activeTargets;
    if (!chosenTargets.length || !exportReady) {
      return;
    }
    const requestId =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `export-${Date.now()}`;
    requestIdRef.current = requestId;
    setExporting(true);
    setProgress({ completed: 0, total: buildLayerExportItems(chosenTargets, overrideSpecs).length });
    runTargetsExport(studioCtx, chosenTargets, {
      overrideSettings: overrideSpecs,
      zip,
      mergePdf: allPdf && mergePdf,
      requestId,
    }).then(
      (result) => {
        requestIdRef.current = undefined;
        setExporting(false);
        setProgress(null);
        if (!result || result.canceled) {
          return;
        }
        setFailures(result.failed ?? []);
        if (!(result.failed?.length)) {
          closeBatchExportDialog();
        }
      },
      () => {
        requestIdRef.current = undefined;
        setExporting(false);
        setProgress(null);
      },
    );
  };

  const toggleKey = (key: string, checked: boolean) => {
    setCheckedKeys((prev) => {
      const next = new Set(prev);
      if (checked) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return next;
    });
  };

  const progressPercent =
    progress && progress.total > 0
      ? Math.round((progress.completed / progress.total) * 100)
      : 0;

  return (
    <Modal
      open={open}
      width={680}
      title={t("Batch export")}
      onCancel={handleClose}
      destroyOnHidden
      footer={[
        <Button key="cancel" onClick={handleClose}>
          {exporting ? t("Cancel export") : t("Cancel")}
        </Button>,
        ...(failures.length > 0
          ? [
              <Button
                key="retry"
                disabled={exporting}
                onClick={() => handleExport(true)}
              >
                {t("Retry failed ({count})", { count: failures.length })}
              </Button>,
            ]
          : []),
        <Button
          key="export"
          type="primary"
          loading={exporting}
          disabled={!items.length || !exportReady}
          onClick={() => handleExport(false)}
        >
          {t("Export ({count})", { count: items.length })}
        </Button>,
      ]}
    >
      <Flex vertical gap={12}>
        {!exportReady && (
          <Alert
            type="warning"
            showIcon
            message={t("Layer export is available in the desktop app.")}
          />
        )}
        {exporting && progress && progress.total > 0 && (
          <Flex vertical gap={4}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t("Exporting {completed}/{total}", {
                completed: progress.completed,
                total: progress.total,
              })}
            </Typography.Text>
            <Progress percent={progressPercent} size="small" />
          </Flex>
        )}
        {failures.length > 0 && (
          <Alert
            type="error"
            showIcon
            message={t("{count} item(s) failed to export", {
              count: failures.length,
            })}
            description={failures
              .slice(0, 3)
              .map((f) => `${f.name}: ${f.error}`)
              .join(" · ")}
          />
        )}
        <Flex align="center" justify="space-between" wrap gap={8}>
          <Space size={16} wrap>
            <Checkbox
              checked={useSavedSpecs}
              onChange={(e) => setUseSavedSpecs(e.target.checked)}
            >
              {t("Use saved layer presets")}
            </Checkbox>
            {hasNested && (
              <Checkbox
                checked={skipNested}
                onChange={(e) => setSkipNested(e.target.checked)}
              >
                {t("Skip nested children")}
              </Checkbox>
            )}
            {items.length > 1 && (
              <Checkbox
                checked={zip}
                onChange={(e) => setZip(e.target.checked)}
              >
                {t("Export as ZIP")}
              </Checkbox>
            )}
            {allPdf && !zip && (
              <Checkbox
                checked={mergePdf}
                onChange={(e) => setMergePdf(e.target.checked)}
              >
                {t("Merge into single PDF")}
              </Checkbox>
            )}
          </Space>
        </Flex>

        {!useSavedSpecs && (
          <Flex vertical gap={8}>
            <Flex align="center" justify="space-between">
              <Typography.Text strong>{t("Export settings")}</Typography.Text>
              <Button
                size="small"
                icon={<PlusOutlined />}
                onClick={() =>
                  setSharedSpecs((prev) => [
                    ...prev,
                    createDefaultExportSetting({
                      format: "png",
                      constraint: {
                        type: "scale",
                        value: prev.some(
                          (s) =>
                            s.constraint.type === "scale" &&
                            s.constraint.value === 2,
                        )
                          ? 3
                          : 2,
                      },
                    }),
                  ])
                }
              >
                {t("Add preset")}
              </Button>
            </Flex>
            {sharedSpecs.map((spec, index) => (
              <Flex key={spec.id} align="center" gap={8}>
                <AutoComplete
                  size="small"
                  style={{ width: 88 }}
                  disabled={spec.format === "svg" || spec.format === "pdf"}
                  options={SCALE_OPTIONS}
                  value={
                    spec.format === "svg" || spec.format === "pdf"
                      ? "1x"
                      : formatConstraint(spec.constraint)
                  }
                  onChange={(raw) => {
                    const parsed = parseConstraintInput(raw);
                    if (parsed) {
                      setSharedSpecs((prev) =>
                        prev.map((item, idx) =>
                          idx === index
                            ? {
                                ...item,
                                constraint: parsed,
                                suffix: defaultExportSuffix(parsed),
                              }
                            : item,
                        ),
                      );
                    }
                  }}
                />
                <Input
                  size="small"
                  style={{ width: 120 }}
                  placeholder={t("Suffix")}
                  value={spec.suffix}
                  onChange={(e) =>
                    setSharedSpecs((prev) =>
                      prev.map((item, idx) =>
                        idx === index ? { ...item, suffix: e.target.value } : item,
                      ),
                    )
                  }
                />
                <Select<ExportFormat>
                  size="small"
                  style={{ width: 96 }}
                  value={spec.format}
                  onChange={(format) =>
                    setSharedSpecs((prev) =>
                      prev.map((item, idx) => {
                        if (idx !== index) {
                          return item;
                        }
                        if (format === "svg" || format === "pdf") {
                          const prevAuto = defaultExportSuffix(item.constraint);
                          const keepAuto = item.suffix === prevAuto;
                          const fixed = { type: "scale" as const, value: 1 };
                          return {
                            ...item,
                            format,
                            constraint: fixed,
                            ...(keepAuto
                              ? { suffix: defaultExportSuffix(fixed) }
                              : {}),
                          };
                        }
                        return { ...item, format };
                      }),
                    )
                  }
                  options={EXPORT_FORMATS.map((format) => ({
                    value: format,
                    label: format === "jpeg" ? "JPG" : format.toUpperCase(),
                  }))}
                />
                <Button
                  type="text"
                  size="small"
                  disabled={sharedSpecs.length <= 1}
                  icon={<MinusOutlined />}
                  onClick={() =>
                    setSharedSpecs((prev) =>
                      prev.filter((_, idx) => idx !== index),
                    )
                  }
                />
              </Flex>
            ))}
            <Space size={16} wrap>
              <Flex align="center" gap={6}>
                <Switch
                  size="small"
                  checked={contentsOnly}
                  onChange={setContentsOnly}
                />
                <Typography.Text>{t("Contents only")}</Typography.Text>
              </Flex>
              <Flex align="center" gap={6}>
                <Switch
                  size="small"
                  checked={includeBoundingBox}
                  onChange={setIncludeBoundingBox}
                />
                <Typography.Text>
                  {t("Include shadows / bleed")}
                </Typography.Text>
              </Flex>
            </Space>
          </Flex>
        )}

        <Scrollbar
          scrollX={false}
          style={{
            maxHeight: 280,
            border: "1px solid var(--ant-color-border-secondary, rgba(128,128,128,0.2))",
            borderRadius: 6,
          }}
        >
          <Flex vertical style={{ padding: 8 }} gap={6}>
            {targets.map((target: ExportTarget) => {
              const specs =
                overrideSpecs ??
                (target.settings.length > 0
                  ? target.settings
                  : [createDefaultExportSetting()]);
              const checked =
                checkedKeys.has(target.key) &&
                !(skipNested && target.isNestedChild);
              const firstSpec = specs[0];
              const est = estimateExportDimensions(
                firstSpec.constraint,
                target.width,
                target.height,
              );
              return (
                <Flex
                  key={target.key}
                  align="center"
                  justify="space-between"
                  gap={8}
                  style={{
                    padding: "4px 6px",
                    opacity: skipNested && target.isNestedChild ? 0.45 : 1,
                  }}
                >
                  <Checkbox
                    checked={checked}
                    disabled={skipNested && target.isNestedChild}
                    onChange={(e) => toggleKey(target.key, e.target.checked)}
                  >
                    <Space size={6}>
                      <span>{target.name}</span>
                      {target.svgSource && <Tag>SVG</Tag>}
                      {target.isNestedChild && (
                        <Tag>{t("Nested child")}</Tag>
                      )}
                    </Space>
                  </Checkbox>
                  <Space size={6}>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {specs.length === 1
                        ? `${formatExportRelativePath(target.name, firstSpec)} · ${est.width}×${est.height}`
                        : t("{count} presets", { count: specs.length })}
                    </Typography.Text>
                    {exportReady && (
                      <Popover
                        trigger="click"
                        placement="left"
                        destroyOnHidden
                        content={
                          <BatchRowPreview
                            studioCtx={studioCtx}
                            target={target}
                            spec={firstSpec}
                          />
                        }
                      >
                        <Button
                          type="text"
                          size="small"
                          icon={<EyeOutlined />}
                          aria-label={t("Preview")}
                        />
                      </Popover>
                    )}
                  </Space>
                </Flex>
              );
            })}
          </Flex>
        </Scrollbar>
      </Flex>
    </Modal>
  );
});
