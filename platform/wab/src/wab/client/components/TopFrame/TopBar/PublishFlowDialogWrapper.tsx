import { PublishModal } from "@/wab/client/components/TopFrame/TopBar/PublishModal";
import { ensureWebsiteVersionSaved } from "@/wab/client/components/TopFrame/TopBar/publish-website";
import { useErrorMessage } from "@/wab/client/hooks/useErrorMessage";
import { useI18n } from "@/wab/client/i18n";

/** @format */

import { apiKey } from "@/wab/client/api";
import PublishFlowDialog, {
  SubsectionMeta,
  VisibleEnableBlockReadOnly,
} from "@/wab/client/components/TopFrame/TopBar/PublishFlowDialog";
import { StatusPlasmicHosting } from "@/wab/client/components/TopFrame/TopBar/SubsectionPlasmicHosting";
import {
  StatusSaveVersion,
  mkSaveVersionPublishState,
} from "@/wab/client/components/TopFrame/TopBar/SubsectionSaveVersion";
import { topFrameTourSignals } from "@/wab/client/components/TopFrame/TopFrameChrome";
import { personalProjectPaywallMessage } from "@/wab/client/components/widgets/plasmic/ShareDialogContent";
import { useAppCtx } from "@/wab/client/contexts/AppContexts";
import { useTopFrameCtx } from "@/wab/client/frame-ctx/top-frame-ctx";
import { PlasmicPublishFlowDialog__VariantMembers } from "@/wab/client/plasmic/plasmic_kit_continuous_deployment/PlasmicPublishFlowDialog";
import { TutorialEventsType } from "@/wab/client/tours/tutorials/tutorials-events";
import { trackEvent } from "@/wab/client/tracking";
import { ApiBranch, ApiProject } from "@/wab/shared/ApiSchema";
import { spawn, waitUntil } from "@/wab/shared/common";
import { message } from "antd";
import * as React from "react";
import useSWR from "swr";

export type PublishState = undefined | "publishing" | "success" | "failure";

interface PublishFlowDialogWrapperProps {
  project: ApiProject;
  refreshProjectAndPerms: () => void;
  activatedBranch: ApiBranch | undefined;
  editorPerm: boolean;
  latestPublishedVersionData:
    { revisionId: string; version: string } | undefined;
  revisionNum: number;
  showPublishModal: boolean;
  keepPublishModalOpen: boolean;
  setShowPublishModal: (val: boolean) => Promise<void>;
}

export const PublishFlowDialogWrapper = function PublishFlowDialogWrapper({
  project,
  refreshProjectAndPerms,
  activatedBranch,
  editorPerm,
  latestPublishedVersionData,
  revisionNum,
  showPublishModal,
  setShowPublishModal,
  keepPublishModalOpen,
}: PublishFlowDialogWrapperProps) {
  const { t: studioUiT } = useI18n();

  const appCtx = useAppCtx();
  const { hostFrameApi } = useTopFrameCtx();
  const projectId = project.id;
  const publishModalOpen = showPublishModal || keepPublishModalOpen;
  const [hasOpenedPublishModal, setHasOpenedPublishModal] =
    React.useState(publishModalOpen);
  React.useEffect(() => {
    if (publishModalOpen) {
      setHasOpenedPublishModal(true);
    }
  }, [publishModalOpen]);

  const [previewSucceeded, setPreviewSucceeded] = React.useState(false);
  const [previewEnabled, setPreviewEnabled] = React.useState(true);
  const publishingRef = React.useRef(false);
  const [publishing, setPublishing] = React.useState(false);
  const [unpublishing, setUnpublishing] = React.useState(false);
  const [previewEntryPath, setPreviewEntryPath] = React.useState("");
  const previewEntryPathDirtyRef = React.useRef(false);
  const handleSetPreviewEntryPath = React.useCallback((path: string) => {
    previewEntryPathDirtyRef.current = true;
    setPreviewEntryPath(path);
  }, []);
  const [previewBusy, setPreviewBusy] = React.useState(false);
  const [previewError, setPreviewError] = React.useState<unknown>();
  const [statusSaveVersion, setStatusSaveVersion] = React.useState<
    StatusSaveVersion | undefined
  >(undefined);
  React.useEffect(() => {
    if (!publishingRef.current) {
      setPreviewSucceeded(false);
      setStatusSaveVersion(undefined);
      setPreviewError(undefined);
    }
  }, [revisionNum]);
  const previewAvailable = !!appCtx.appConfig.previewOrigin && !activatedBranch;
  const {
    data: previewResult,
    error: previewLoadError,
    mutate: refreshPreview,
  } = useSWR(
    previewAvailable && (publishModalOpen || publishing)
      ? apiKey("getPreviewPublication", projectId)
      : null,
    () => appCtx.api.getPreviewPublication(projectId),
  );
  const previewLoading =
    previewAvailable && publishModalOpen && !previewResult && !previewLoadError;
  React.useEffect(() => {
    if (previewResult?.publication && !previewEntryPathDirtyRef.current) {
      setPreviewEntryPath(previewResult.publication.entryPath);
    }
  }, [previewResult]);
  const {
    data: publishPages,
    error: pagesError,
    mutate: refreshPages,
  } = useSWR(
    previewAvailable && (publishModalOpen || publishing)
      ? ["publishPages", projectId, revisionNum]
      : null,
    () => hostFrameApi.getPublishPages(),
  );
  useErrorMessage(
    previewError || previewLoadError || pagesError,
    previewAvailable
      ? "Website publishing failed"
      : "The latest publish failed",
  );
  const publishWebsite = async () => {
    setPreviewBusy(true);
    return await (async () => {
      const result = await appCtx.api.publishPreviewPublication(
        projectId,
        previewEntryPath || undefined,
      );
      await refreshPreview(result, false);
      setPreviewSucceeded(true);
      refreshProjectAndPerms();
    })().finally(() => {
      setPreviewBusy(false);
    });
  };
  const unpublishWebsite = async () => {
    if (publishingRef.current || unpublishing || !editorPerm) {
      return;
    }
    setUnpublishing(true);
    setPreviewSucceeded(false);
    setPreviewError(undefined);
    setStatusSaveVersion(undefined);
    return await (async () => {
      await appCtx.api.unpublishPreviewPublication(projectId);
      await refreshPreview();
      refreshProjectAndPerms();
      void message.success({ content: studioUiT("Website unpublished") });
    })()
      .catch(async (error) => {
        setPreviewError(error);
      })
      .finally(() => {
        setUnpublishing(false);
      });
  };

  const [view, setView] = React.useState<
    PlasmicPublishFlowDialog__VariantMembers["view"] | undefined
  >(undefined);
  React.useEffect(() => {
    if (!publishModalOpen) {
      setView(undefined);
      previewEntryPathDirtyRef.current = false;
      if (!publishingRef.current) {
        setPreviewError(undefined);
      }
    }
  }, [publishModalOpen]);
  const isVisible = showPublishModal || keepPublishModalOpen;

  const [publishState, setPublishState] =
    React.useState<PublishState>(undefined);

  const [vebSaveVersion, setVEBSaveVersion] =
    React.useState<VisibleEnableBlockReadOnly>({
      visible: true,
      enable: false,
      block: true,
    });
  const [versionTags, setVersionTags] = React.useState([] as string[]);
  const [versionDescription, setVersionDescription] = React.useState("");
  const [vebPlasmicHosting, setVEBPlasmicHosting] =
    React.useState<VisibleEnableBlockReadOnly>({
      visible: false,
      enable: false,
      block: true,
    });
  const [statusPlasmicHosting, setStatusPlasmicHosting] = React.useState<
    StatusPlasmicHosting | undefined
  >(undefined);
  const { data: domainsResult } = useSWR(
    isVisible && !previewAvailable
      ? apiKey(`getDomainsForProject`, projectId)
      : null,
    () =>
      !activatedBranch && appCtx.appConfig.enablePlasmicHosting
        ? appCtx.api.getDomainsForProject(projectId)
        : undefined,
    { revalidateOnMount: true },
  );
  const domains = domainsResult?.domains ?? [];

  const subsectionMeta: SubsectionMeta = {
    saveVersion: {
      ...vebSaveVersion,
      setVisibleEnableBlock: (v: boolean, e: boolean, b: boolean) => {
        setVEBSaveVersion({ visible: v, enable: e, block: b });
        setVEBPlasmicHosting((prev) => ({
          ...prev,
          enable: domains.length > 0 ? e : false,
        }));
      },
      setup: {
        tags: versionTags,
        setTags: setVersionTags,
        description: versionDescription,
        setDescription: setVersionDescription,
      },
      status: statusSaveVersion,
    },
    plasmicHosting: {
      ...vebPlasmicHosting,
      setVisibleEnableBlock: (v: boolean, e: boolean, b: boolean) =>
        setVEBPlasmicHosting({
          visible: v,
          enable: e && vebSaveVersion.enable,
          block: b,
        }),
      setup: {
        domains,
      },
      status: statusPlasmicHosting,
    },
  };

  const publish = () => {
    if (
      publishingRef.current ||
      !editorPerm ||
      previewLoading ||
      previewLoadError ||
      (previewAvailable && (!publishPages || pagesError))
    ) {
      return;
    }
    publishingRef.current = true;
    setPublishing(true);
    setPreviewSucceeded(false);
    setPreviewError(undefined);
    spawn(
      (async () => {
        topFrameTourSignals?.dispatch({
          type: TutorialEventsType.PublishModalButtonClicked,
        });
        setView("status");
        trackEvent("Publish", {
          save: vebSaveVersion.enable,
          plasmicHosting: vebPlasmicHosting.enable,
        });

        const _statusSaveVersion: StatusSaveVersion = {
          enabled: vebSaveVersion.enable,
        };
        const _statusPlasmicHosting: StatusPlasmicHosting = {
          enabled: vebPlasmicHosting.enable,
          revalidateResult: undefined,
          revalidateResponse: undefined,
        };

        setStatusSaveVersion({ ..._statusSaveVersion });
        setStatusPlasmicHosting({ ..._statusPlasmicHosting });

        if (_statusSaveVersion.enabled) {
          const publishResult = await hostFrameApi
            .publishVersion(
              versionTags,
              versionDescription,
              activatedBranch?.id,
            )
            .catch((error) => {
              setStatusSaveVersion({
                ..._statusSaveVersion,
                result: "UnknownError",
              });
              throw error;
            });
          _statusSaveVersion.result = publishResult;
          setStatusSaveVersion({ ..._statusSaveVersion });

          if (previewAvailable) {
            ensureWebsiteVersionSaved(publishResult);
          } else {
            try {
              ensureWebsiteVersionSaved(publishResult);
            } catch {
              return;
            }
          }

          setVersionTags([] as string[]);
          setVersionDescription("");

          const versionId = await hostFrameApi.getLatestPublishedVersionId();
          if (versionId && !previewAvailable) {
            await waitUntil(
              async () => {
                const { status } = await appCtx.api.getPkgVersionPublishStatus(
                  project.id,
                  versionId,
                );
                return status === "ready";
              },
              { timeout: 5000 },
            );
          }

          setStatusSaveVersion({
            ..._statusSaveVersion,
            result: "Success",
          });
        }

        if (previewAvailable && previewEnabled) {
          await publishWebsite();
        }

        if (_statusPlasmicHosting.enabled) {
          setStatusPlasmicHosting({
            ..._statusPlasmicHosting,
            revalidateResult: "started",
          });
          const response = await appCtx.api.revalidatePlasmicHosting(projectId);
          setStatusPlasmicHosting({
            ..._statusPlasmicHosting,
            revalidateResult: "finished",
            revalidateResponse: response,
          });
          topFrameTourSignals.dispatch({
            type: TutorialEventsType.HostingPublished,
            params: {
              response,
            },
          });
        }
      })()
        .catch(async (error) => {
          setPreviewError(error);
        })
        .finally(() => {
          publishingRef.current = false;
          setPublishing(false);
        }),
    );
  };

  const resetStatus = () => {
    setStatusSaveVersion(undefined);
    setPreviewError(undefined);
    setPreviewSucceeded(false);
  };

  React.useEffect(() => {
    setPublishState(
      previewError
        ? "failure"
        : publishing
          ? "publishing"
          : (mkSaveVersionPublishState(statusSaveVersion) ??
            (previewSucceeded ? "success" : undefined)),
    );
  }, [statusSaveVersion, previewError, publishing, previewSucceeded]);

  React.useEffect(() => {
    if (publishState === "success") {
      void message.success({ content: studioUiT("Published successfully") });
    } else if (publishState === "failure" && !previewError) {
      void message.error({
        content:
          statusSaveVersion?.result === "PaywallError"
            ? personalProjectPaywallMessage
            : studioUiT("The latest publish failed"),
      });
    }
  }, [publishState, previewError]);

  return (
    <>
      {(publishModalOpen || hasOpenedPublishModal) && (
        <PublishFlowDialog
          renderDialog={(body, footer) => (
            <PublishModal
              open={publishModalOpen}
              compact={previewAvailable}
              busy={
                publishState === "publishing" || previewBusy || unpublishing
              }
              onClose={() => {
                setView(undefined);
                void setShowPublishModal(false);
              }}
              footer={footer}
            >
              {body}
            </PublishModal>
          )}
          appCtx={appCtx}
          revisionNum={revisionNum}
          website={
            previewAvailable
              ? {
                  publication: previewResult?.publication,
                  enabled: previewEnabled,
                  setEnabled: setPreviewEnabled,
                  pages: publishPages ?? [],
                  entryPath: previewEntryPath,
                  setEntryPath: handleSetPreviewEntryPath,
                  busy: publishing || unpublishing,
                  phase: unpublishing
                    ? "unpublishing"
                    : previewBusy
                      ? "building"
                      : previewSucceeded
                        ? "integrations"
                        : "saving",
                  loading:
                    previewLoading ||
                    !publishPages ||
                    !!previewLoadError ||
                    !!pagesError,
                  error: previewError || previewLoadError || pagesError,
                  canEdit: editorPerm,
                  unpublish: () => spawn(unpublishWebsite()),
                  retry: () => {
                    void refreshPreview();
                    void refreshPages();
                  },
                }
              : undefined
          }
          latestPublishedVersionData={latestPublishedVersionData}
          project={project}
          refreshProjectAndPerms={refreshProjectAndPerms}
          activatedBranch={activatedBranch}
          closeDialog={() => {
            setView(undefined);
            void setShowPublishModal(false);
          }}
          setView={setView}
          subsectionMeta={subsectionMeta}
          view={view}
          publish={publish}
          resetStatus={resetStatus}
          publishState={publishState}
        />
      )}
    </>
  );
};

export default PublishFlowDialogWrapper;
