import styles from "@/wab/client/components/TopFrame/TopBar/PreviewPublishSection.module.scss";
import { reactConfirm } from "@/wab/client/components/quick-modals";
import { useI18n } from "@/wab/client/i18n";
import { GlobalOutlined } from "@ant-design/icons";
import type { PreviewPage, PreviewPublication } from "@plasmic-shared/preview";
import { Scrollbar } from "@shiguang2/components/esm/scrollbar";
import {
  Button,
  Checkbox,
  Flex,
  Select,
  Steps,
  Typography,
  message,
} from "antd";
import copy from "copy-to-clipboard";
import React from "react";
import themeStyles from "@/wab/client/components/TopFrame/TopBar/PreviewPublishSection.module.less";

export interface PreviewPublishSectionProps {
  publication: PreviewPublication | null | undefined;
  pages: PreviewPage[];
  enabled: boolean;
  setEnabled: (value: boolean) => void;
  hasActions: boolean;
  saveLabel: "Save version";
  currentVersion: string;
  entryPath: string;
  setEntryPath: (value: string) => void;
  busy: boolean;
  phase?: "saving" | "building" | "unpublishing" | "integrations";
  success: boolean;
  current: boolean;
  loading: boolean;
  error?: unknown;
  canEdit: boolean;
  publish: () => void;
  unpublish: () => void;
  close: () => void;
  nextVersion?: string;
  releaseDetails?: React.ReactNode;
  renderDialog: (
    body: React.ReactNode,
    footer: React.ReactNode,
  ) => React.ReactNode;
}

export default function PreviewPublishSection(
  props: PreviewPublishSectionProps,
) {
  const { t } = useI18n();

  const {
    publication,
    pages,
    enabled,
    setEnabled,
    hasActions,
    saveLabel,
    entryPath,
    setEntryPath,
    busy,
    phase,
    success,
    current,
    loading,
    error,
    canEdit,
    publish,
    unpublish,
    close,
    nextVersion,
    releaseDetails,
    renderDialog,
  } = props;
  const [confirming, setConfirming] = React.useState(false);
  const live = !!publication?.enabled;
  const copyLink = () => {
    if (!publication?.enabled) {
      return;
    }
    if (copy(publication.url)) {
      void message.success({ content: t("Link copied") });
    } else {
      void message.error({ content: t("Could not copy link") });
    }
  };
  const primaryLabel = busy
    ? "Publishing…"
    : success
      ? enabled
        ? "Copy website link"
        : "Done"
      : error
        ? "Retry publishing"
        : !enabled
          ? saveLabel
          : current
            ? "Already up to date"
            : live
              ? "Update publication"
              : "Publish";
  const websiteHint = busy
    ? t("You can close this window. Publishing will continue.")
    : live
      ? current || success
        ? t("Your latest content is live. Share the website link with others.")
        : t(
            "Your edits are not live yet. The previous website remains available.",
          )
      : t("Publish to create a separate website link for others to use.");

  return renderDialog(
    <div className={themeStyles.root} id="publish-flow-dialog-root">
      <Scrollbar scrollX={false} className={styles.scroll}>
        <div className={styles.body}>
          <section
            aria-label={t("Published website")}
            aria-busy={busy}
            className={styles.section}
          >
            <div className={styles.header}>
              <span className={styles.icon} aria-hidden>
                <GlobalOutlined />
              </span>
              <h3>{t("Published website")}</h3>
              <span className={live ? styles.live : styles.offline}>
                {t(busy ? "Publishing…" : live ? "Live" : "Not published")}
              </span>
            </div>
            <p className={styles.description}>{websiteHint}</p>
            {live && (
              <div className={styles.publication}>
                <div className={styles.metaRow}>
                  <span className={styles.fieldLabel}>{t("Live website")}</span>
                  <span className={styles.fieldLabel}>
                    {t("Published version: {part1}", {
                      part1: publication.version,
                    })}
                  </span>
                </div>
                <div className={styles.linkRow}>
                  <a
                    href={publication.url}
                    title={publication.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {publication.url}
                  </a>
                  <Button size="small" onClick={copyLink}>
                    {t("Copy link")}
                  </Button>
                </div>
              </div>
            )}
            <div className={styles.field}>
              <label htmlFor="preview-entry-page">{t("Entry page")}</label>
              <Select
                id="preview-entry-page"
                aria-label={t("Entry page")}
                value={entryPath || undefined}
                placeholder={t("First page (default)")}
                className={styles.input}
                disabled={busy || loading || !canEdit}
                onChange={setEntryPath}
                options={pages
                  .filter((page) => !page.path.includes("["))
                  .map((page) => ({
                    value: page.path,
                    label: `${page.name} (${page.path})`,
                  }))}
              />
            </div>
            <Checkbox
              className={styles.versionUpdate}
              checked={enabled}
              disabled={busy || loading || !canEdit}
              onChange={(event) => setEnabled(event.target.checked)}
            >
              {t("Also update website when saving a version")}
            </Checkbox>
            {live && (
              <Button
                type="link"
                danger
                className={styles.unpublish}
                disabled={busy || !canEdit || confirming || loading}
                onClick={async () => {
                  setConfirming(true);
                  return await (async () => {
                    if (
                      await reactConfirm({
                        title: t("Unpublish website"),
                        message: t(
                          "The website link will stop working. You can publish again later.",
                        ),
                      })
                    ) {
                      unpublish();
                    }
                  })().finally(() => {
                    setConfirming(false);
                  });
                }}
              >
                {t("Unpublish website")}
              </Button>
            )}
            {busy && enabled && phase !== "unpublishing" && (
              <div className={styles.progress}>
                <Steps
                  direction="vertical"
                  size="small"
                  current={
                    phase === "integrations" ? 3 : phase === "building" ? 1 : 0
                  }
                  items={[
                    { title: t("Save current version") },
                    { title: t("Build interactive website") },
                    { title: t("Update website link") },
                  ]}
                />
              </div>
            )}
            {!!error && live && (
              <Typography.Text type="secondary">
                {t("The previous website remains available.")}
              </Typography.Text>
            )}
          </section>
          <hr className={styles.divider} />
          {releaseDetails}
        </div>
      </Scrollbar>
    </div>,
    <Flex align="center" justify="flex-end" gap={8} wrap>
      <Typography.Text type="secondary" className={styles.footerNote}>
        {busy
          ? t("Publishing…")
          : !canEdit
            ? t("You do not have permission to publish this project.")
            : !enabled
              ? t(saveLabel)
              : nextVersion && !success
                ? t("Publishing automatically saves version {version}.", {
                    version: nextVersion,
                  })
                : enabled && (current || success)
                  ? t("All changes are live.")
                  : t("Publish the saved version and update the website.")}
      </Typography.Text>
      {(busy || (success && enabled)) && (
        <Button type="text" onClick={close}>
          {t(busy ? "Continue in background" : "Done")}
        </Button>
      )}
      <Button
        type="primary"
        id="publish-flow-dialog-publish-btn"
        aria-label={t(primaryLabel)}
        disabled={
          busy ||
          loading ||
          (!success && (!canEdit || (enabled ? current : !hasActions)))
        }
        loading={busy}
        onClick={success ? (enabled ? copyLink : close) : publish}
      >
        {t(primaryLabel)}
      </Button>
    </Flex>,
  );
}
