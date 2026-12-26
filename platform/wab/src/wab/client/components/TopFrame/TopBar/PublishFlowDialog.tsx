import { showError } from "@/wab/client/ErrorNotifications";
import { useGetDomainsForProject } from "@/wab/client/api-hooks";
import { AppCtx } from "@/wab/client/app-ctx";
import PreviewPublishSection, {
  PreviewPublishSectionProps,
} from "@/wab/client/components/TopFrame/TopBar/PreviewPublishSection";
import { PublishVersionSection } from "@/wab/client/components/TopFrame/TopBar/PublishVersionSection";
import {
  SetupPlasmicHosting,
  StatusPlasmicHosting,
} from "@/wab/client/components/TopFrame/TopBar/SubsectionPlasmicHosting";
import {
  SetupSaveVersion,
  StatusSaveVersion,
} from "@/wab/client/components/TopFrame/TopBar/SubsectionSaveVersion";
import { topFrameTourSignals } from "@/wab/client/components/TopFrame/TopFrameChrome";
import {
  SiteDiffs,
  SplitStatusUpdateSummarySection,
} from "@/wab/client/components/modals/SiteDiffs";
import { useTopFrameCtx } from "@/wab/client/frame-ctx/top-frame-ctx";
import { useErrorMessage } from "@/wab/client/hooks/useErrorMessage";
import { useI18n } from "@/wab/client/i18n";
import {
  DefaultPublishFlowDialogProps,
  PlasmicPublishFlowDialog,
  PlasmicPublishFlowDialog__VariantMembers,
} from "@/wab/client/plasmic/plasmic_kit_continuous_deployment/PlasmicPublishFlowDialog";
import { TutorialEventsType } from "@/wab/client/tours/tutorials/tutorials-events";
import { ApiBranch, ApiProject } from "@/wab/shared/ApiSchema";
import { spawn } from "@/wab/shared/common";
import { DEVFLAGS } from "@/wab/shared/devflags";
import { prodUrlForProject } from "@/wab/shared/project-urls";
import type {
  ChangeLogEntry,
  SemVerReleaseType,
} from "@/wab/shared/site-diffs";
import { filterUsefulDiffs } from "@/wab/shared/site-diffs/filter-useful-diffs";
import { Button, Skeleton } from "antd";
import * as React from "react";

export interface VisibleEnableBlockReadOnly {
  visible: boolean;
  enable: boolean;
  block: boolean;
}
export interface VisibleEnableBlock extends VisibleEnableBlockReadOnly {
  setVisibleEnableBlock: (v: boolean, e: boolean, b: boolean) => void;
}

export interface SubsectionMeta {
  saveVersion: VisibleEnableBlock & {
    setup: SetupSaveVersion;
    status?: StatusSaveVersion;
  };
  plasmicHosting: VisibleEnableBlock & {
    setup: SetupPlasmicHosting;
    status?: StatusPlasmicHosting;
  };
}

interface PublishFlowDialogProps extends DefaultPublishFlowDialogProps {
  website?: Omit<
    PreviewPublishSectionProps,
    | "publish"
    | "close"
    | "success"
    | "current"
    | "loading"
    | "nextVersion"
    | "releaseDetails"
    | "hasActions"
    | "currentVersion"
    | "saveLabel"
    | "renderDialog"
  > & { loading: boolean; retry: () => void };
  renderDialog: PreviewPublishSectionProps["renderDialog"];
  revisionNum?: number;
  latestPublishedVersionData:
    { revisionId: string; version: string } | undefined;
  appCtx: AppCtx;
  project: ApiProject;
  refreshProjectAndPerms: () => void;
  activatedBranch: ApiBranch | undefined;
  closeDialog: () => void;
  subsectionMeta: SubsectionMeta;
  setView: (
    view: PlasmicPublishFlowDialog__VariantMembers["view"] | undefined,
  ) => void;
  publish: () => void;
  resetStatus: () => void;
}

function PublishFlowDialog(props: PublishFlowDialogProps) {
  const { t } = useI18n();

  const {
    appCtx,
    project,
    refreshProjectAndPerms,
    activatedBranch: _activatedBranch,
    latestPublishedVersionData: latestRelease,
    closeDialog,
    subsectionMeta,
    view,
    setView,
    publish,
    resetStatus,
    website,
    revisionNum,
    publishState,
    renderDialog,
    ...rest
  } = props;
  const { hostFrameApi } = useTopFrameCtx();
  const projectId = project.id;

  const [loadingVersion, setLoadingVersion] = React.useState(true);
  const [versionError, setVersionError] = React.useState(false);
  const [nextVersion, setNextVersion] = React.useState<{
    version: string;
    releaseType?: SemVerReleaseType;
    changeLog: ChangeLogEntry[];
  }>();
  const [versionRequestSeq, setVersionRequestSeq] = React.useState(0);
  const reloadVersion = () => setVersionRequestSeq((seq) => seq + 1);
  const viewRef = React.useRef(view);
  const nextVersionRef = React.useRef(nextVersion);
  const hasWebsiteRef = React.useRef(!!website);
  const setSaveVersionVEBRef = React.useRef(
    subsectionMeta.saveVersion.setVisibleEnableBlock,
  );
  React.useLayoutEffect(() => {
    viewRef.current = view;
    nextVersionRef.current = nextVersion;
    hasWebsiteRef.current = !!website;
    setSaveVersionVEBRef.current =
      subsectionMeta.saveVersion.setVisibleEnableBlock;
  }, [view, nextVersion, website, subsectionMeta.saveVersion]);
  const versionRequestRef = React.useRef(0);
  React.useEffect(() => {
    const requestId = ++versionRequestRef.current;
    let cancelled = false;
    setLoadingVersion(true);
    setVersionError(false);
    setNextVersion(undefined);
    spawn(
      hostFrameApi
        .calculateNextPublishVersion()
        .then((next) => {
          if (cancelled || requestId !== versionRequestRef.current) {
            return;
          }
          setNextVersion(next);
          if (hasWebsiteRef.current || viewRef.current !== "status") {
            if (next) {
              setSaveVersionVEBRef.current(true, true, false);
            } else {
              setSaveVersionVEBRef.current(true, false, true);
            }
          }
        })
        .catch((error) => {
          if (cancelled || requestId !== versionRequestRef.current) {
            return;
          }
          showError(error, { title: "Failed to load publishing settings" });
          setVersionError(true);
        })
        .finally(() => {
          if (!cancelled && requestId === versionRequestRef.current) {
            setLoadingVersion(false);
          }
        }),
    );
    return () => {
      cancelled = true;
    };
  }, [hostFrameApi, versionRequestSeq]);

  const latestReleaseId = latestRelease?.revisionId;
  const latestReleaseVersion = latestRelease?.version;
  const lastVersionTriggerRef = React.useRef<{
    revisionNum: number | undefined;
    latestReleaseId: string | undefined;
    latestReleaseVersion: string | undefined;
    published: boolean;
    view: PublishFlowDialogProps["view"];
  }>({
    revisionNum,
    latestReleaseId,
    latestReleaseVersion,
    published: publishState === "success",
    view,
  });
  React.useEffect(() => {
    const published = publishState === "success";
    const prev = lastVersionTriggerRef.current;
    lastVersionTriggerRef.current = {
      revisionNum,
      latestReleaseId,
      latestReleaseVersion,
      published,
      view,
    };
    if (
      prev.revisionNum !== revisionNum ||
      ((!!website || view !== "status") &&
        (prev.latestReleaseId !== latestReleaseId ||
          prev.latestReleaseVersion !== latestReleaseVersion)) ||
      (!!website && !prev.published && published && !!nextVersionRef.current) ||
      (!website && prev.view === "status" && view !== "status")
    ) {
      reloadVersion();
    }
  }, [
    revisionNum,
    latestReleaseId,
    latestReleaseVersion,
    publishState,
    website,
    view,
  ]);

  const diffs = !nextVersion ? null : filterUsefulDiffs(nextVersion.changeLog);

  const {
    data: plasmicHostingDomains,
    isLoading: loadingDomains,
    error: domainsError,
    mutate: retryDomains,
  } = useGetDomainsForProject(projectId, !website);

  useErrorMessage(
    !website && domainsError,
    "Failed to load publishing settings",
  );

  if (!website && loadingDomains) {
    return renderDialog(
      <div role="status" aria-label={t("Loading publishing settings…")}>
        <Skeleton active />
      </div>,
      null,
    );
  }

  if (!website && domainsError) {
    return renderDialog(
      <Button
        onClick={() => {
          void retryDomains();
        }}
      >
        {t("Retry")}
      </Button>,
      null,
    );
  }

  const prodUrl = prodUrlForProject(
    DEVFLAGS,
    project,
    plasmicHostingDomains?.domains ?? [],
  );

  if (website) {
    const websiteCurrent =
      !!website.publication?.enabled &&
      !loadingVersion &&
      !versionError &&
      !nextVersion &&
      website.publication.version === latestRelease?.version &&
      (!website.entryPath ||
        website.entryPath === website.publication.entryPath);
    return (
      <PreviewPublishSection
        {...website}
        renderDialog={(body, footer) =>
          renderDialog(
            <>
              {(versionError || (!!website.error && website.loading)) && (
                <Button
                  onClick={() => {
                    reloadVersion();
                    website.retry();
                  }}
                >
                  {t("Retry")}
                </Button>
              )}
              {body}
            </>,
            footer,
          )
        }
        busy={website.busy || publishState === "publishing"}
        loading={website.loading || loadingVersion || versionError}
        success={
          publishState === "success" &&
          !nextVersion &&
          (!website.enabled || websiteCurrent)
        }
        hasActions={subsectionMeta.saveVersion.enable}
        currentVersion={latestRelease?.version ?? ""}
        saveLabel="Save version"
        current={websiteCurrent && !website.error && publishState !== "failure"}
        error={
          website.error ||
          (publishState === "failure"
            ? t("An error occurred when publishing. Please try again!")
            : undefined)
        }
        nextVersion={
          subsectionMeta.saveVersion.enable ? nextVersion?.version : undefined
        }
        publish={publish}
        close={closeDialog}
        releaseDetails={
          <PublishVersionSection
            loading={loadingVersion}
            error={versionError}
            currentVersion={latestRelease?.version}
            nextVersion={nextVersion?.version}
            releaseType={nextVersion?.releaseType}
            description={subsectionMeta.saveVersion.setup.description}
            setDescription={subsectionMeta.saveVersion.setup.setDescription}
            diffs={diffs}
            reviewing={view === "reviewChanges"}
            onReviewChanges={() => setView("reviewChanges")}
            onBack={() => setView(undefined)}
            onViewHistory={() => {
              closeDialog();
              spawn(
                hostFrameApi.switchLeftTab("versions", { highlight: true }),
              );
            }}
            busy={website.busy || publishState === "publishing"}
            canEdit={website.canEdit}
          />
        }
      />
    );
  }

  return renderDialog(
    <>
      {versionError && (
        <Button onClick={reloadVersion}>{t("Retry")}</Button>
      )}
      <PlasmicPublishFlowDialog
        {...rest}
        publishState={publishState}
        projectName={project.name}
        view={view}
        currentVersionNumber={!latestRelease ? "v0.0.1" : latestRelease.version}
        destinationSection={{
          render: (ps, Comp) =>
            prodUrl && (
              <Comp {...ps}>
                <a href={prodUrl} target={"_blank"}>
                  {prodUrl.replace(/^https?:\/\//, "")}
                </a>
              </Comp>
            ),
          props: {},
        }}
        root={{
          id: "publish-flow-dialog-root",
          style: {
            maxHeight: "calc(100vh - 240px)",
            maxWidth: `calc(100vw - 32px)`,
          },
        }}
        cancelButton={{
          onClick: closeDialog,
        }}
        dismissButton={{
          render: () => null,
        }}
        backButton={{
          onClick: () => setView(undefined),
        }}
        publishButton={{
          disabled:
            loadingVersion ||
            versionError ||
            !subsectionMeta.saveVersion.enable,
          onClick: publish,
          id: "publish-flow-dialog-publish-btn",
          children: loadingVersion
            ? t("Loading...")
            : appCtx.appConfig.enablePlasmicHosting &&
                subsectionMeta.plasmicHosting.enable
              ? t(
                  subsectionMeta.saveVersion.enable
                    ? "Save version and publish website"
                    : "Publish website",
                )
              : t("Save version"),
        }}
        startOverButton={{
          children: t("Back to publishing settings"),
          onClick: () => {
            resetStatus();
            setView(undefined);
          },
        }}
        subsectionSaveVersion={{
          props: {
            project,
            closeDialog: closeDialog,
            changesSummary: (
              <SplitStatusUpdateSummarySection diffs={diffs ?? []} />
            ),
            gotoReviewChanges: () => setView("reviewChanges"),
            loading: loadingVersion,
            version: nextVersion?.version,
            releaseType: nextVersion?.releaseType,
            ...subsectionMeta.saveVersion,
          },
        }}
        subsectionPushDeploy={{
          wrap: () => null,
        }}
        subsectionPlasmicHosting={{
          props: {
            style: subsectionMeta.plasmicHosting.visible
              ? {}
              : { display: "none" },
            project,
            refreshProjectAndPerms,
            appCtx,
            ...subsectionMeta.plasmicHosting,
          },
        }}
        subsectionWebhooks={{
          wrap: () => null,
        }}
        container={{
          render: () =>
            !diffs ? null : (
              <div>
                <SiteDiffs diffs={diffs} />
              </div>
            ),
        }}
        addWebhooksPanel={{
          wrap: () => null,
        }}
        addGithubPanel={{
          wrap: () => null,
        }}
        addWebsiteButton={{
          id: "publish-flow-dialog-add-website-btn",
          withIcons: "startIcon",
          onClick: () => {
            topFrameTourSignals.dispatch({
              type: TutorialEventsType.AddWebsiteButtonClicked,
            });
            subsectionMeta.plasmicHosting.setVisibleEnableBlock(
              true,
              false,
              true,
            );
          },
        }}
        addWebsitePanel={{
          wrap: (node) =>
            appCtx.appConfig.enablePlasmicHosting &&
            !subsectionMeta.plasmicHosting.visible &&
            node,
          props: {
            id: "publish-flow-dialog-add-website-panel",
          },
        }}
        addActionsContainer={{
          wrap: (node) =>
            appCtx.appConfig.enablePlasmicHosting &&
            !subsectionMeta.plasmicHosting.visible &&
            node,
        }}
        statusButton={{
          onClick: () => setView("status"),
        }}
      />
    </>,
    null,
  );
}

export default PublishFlowDialog;
