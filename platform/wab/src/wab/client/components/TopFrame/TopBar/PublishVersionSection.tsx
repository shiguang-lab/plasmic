import { SiteDiffs } from "@/wab/client/components/modals/SiteDiffs";
import { useI18n } from "@/wab/client/i18n";
import type {
  ChangeLogEntry,
  SemVerReleaseType,
} from "@/wab/shared/site-diffs";
import { INITIAL_VERSION_NUMBER } from "@/wab/shared/site-diffs";
import { Button, Input } from "antd";
import * as React from "react";
import themeStyles from "@/wab/client/components/TopFrame/TopBar/PublishVersionSection.module.less";
import styles from "@/wab/client/components/TopFrame/TopBar/PublishVersionSection.module.scss";

export function PublishVersionSection({
  loading,
  error = false,
  canEdit = true,
  currentVersion,
  nextVersion,
  releaseType,
  description,
  setDescription,
  diffs,
  reviewing,
  onReviewChanges,
  onBack,
  onViewHistory,
  busy,
}: {
  loading: boolean;
  error?: boolean;
  canEdit?: boolean;
  currentVersion?: string;
  nextVersion?: string;
  releaseType?: SemVerReleaseType;
  description: string;
  setDescription: (value: string) => void;
  diffs: ChangeLogEntry[] | null;
  reviewing: boolean;
  onReviewChanges: () => void;
  onBack: () => void;
  onViewHistory: () => void;
  busy: boolean;
}) {
  const { t } = useI18n();
  const hasChanges = !loading && !error && !!nextVersion;
  const firstPublish = hasChanges && nextVersion === INITIAL_VERSION_NUMBER;
  const statusLabel = loading
    ? t("Computing changes since last publish...")
    : error
      ? t("Failed to load publishing settings")
      : firstPublish
        ? t("You're publishing for the first time!")
        : hasChanges
          ? t("Changes to publish")
          : t("Already up to date");
  const badgeTone =
    loading || error
      ? ""
      : hasChanges
        ? themeStyles.pending
        : themeStyles.ready;
  const detail =
    !loading && !error && releaseType === "major"
      ? t(
          "The new version you're saving contains potentially breaking changes, as some things have been removed or renamed. Please review changes before saving.",
        )
      : null;

  if (reviewing && hasChanges) {
    return (
      <section
        aria-label={t("Version")}
        className={`${themeStyles.root} ${styles.review}`}
      >
        <Button onClick={onBack}>{t("Back")}</Button>
        <SiteDiffs diffs={diffs ?? []} />
      </section>
    );
  }

  return (
    <section
      aria-label={t("Version")}
      className={`${themeStyles.root} ${badgeTone} ${styles.section}`}
    >
      <div className={styles.header}>
        <h3>{t("Version")}</h3>
        <span className={styles.badge}>{statusLabel}</span>
      </div>
      <div className={styles.summary}>
        <div className={styles.versionLine}>
          {(firstPublish ? nextVersion : currentVersion) && (
            <span className={styles.current}>
              {firstPublish ? nextVersion : currentVersion}
            </span>
          )}
          {hasChanges && !firstPublish && nextVersion !== currentVersion && (
            <span className={styles.next}>
              {t("Will save version {version}", { version: nextVersion })}
            </span>
          )}
        </div>
        {detail && <p className={styles.description}>{detail}</p>}
      </div>
      {hasChanges && !busy && (
        <div className={styles.fields}>
          <Input
            value={description}
            disabled={!canEdit}
            placeholder={t("Version description (optional)")}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
      )}
      <div className={styles.actions}>
        {hasChanges && (
          <Button type="link" onClick={onReviewChanges}>
            {t("Review all changes ->")}
          </Button>
        )}
        <Button type="link" onClick={onViewHistory}>
          {t("View history")}
        </Button>
      </div>
    </section>
  );
}
