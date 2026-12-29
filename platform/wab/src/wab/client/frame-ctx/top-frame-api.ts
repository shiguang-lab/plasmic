import { Api } from "@/wab/client/api";
import { MergeModalContext } from "@/wab/client/components/TopFrame/TopFrameChrome";
import { TopBarPromptBillingArgs } from "@/wab/client/components/modals/PricingModal";
import type {
  AiSessionAction,
  AiSessionSnapshot,
} from "@/wab/client/copilot/ai-session-view";
import type { RemoteFileDragEvent } from "@/wab/client/file-drag/file-drag-monitor";
import type { FrameInteraction } from "@/wab/client/frame-ctx/frame-interactions";
import { HostFrameApi } from "@/wab/client/frame-ctx/host-frame-api";
import type { UiLocale } from "@/wab/client/i18n";
import { TopFrameTourState } from "@/wab/client/tours/tutorials/TutorialTours";
import type { UiAppearance } from "@/wab/client/ui-theme";
import { ApiBranch, ApiTeam, ProjectId } from "@/wab/shared/ApiSchema";
import type { LocalAiModel, LocalAiStatus } from "@/wab/shared/copilot/local-edit";
import type { ComponentReuseCommand } from "@/wab/shared/copilot/component-review";
import { DataSourceType } from "@/wab/shared/data-sources-meta/data-source-registry";
import { LocalizationConfig } from "@/wab/shared/localization";
import { Listener } from "history";
import type { DesktopDraft, DesktopDraftSession } from "@/wab/shared/desktop-drafts";
import type { EditorViewMenuState } from "@/wab/shared/desktop-view-menu";
import type { LayerExportPayload, LayerExportResult } from "@/wab/shared/export-settings";

export interface LayerExportProgress {
  requestId: string;
  completed: number;
  total: number;
}

/**
 * API the TopFrame exposes to HostFrame.
 *
 * The TopFrameFullApi type only be used by HostFrameCtx to call exposeHostFrameApi.
 * For normal app use cases, use Api or TopFrameApi types.
 */
export type TopFrameFullApi = {
  exposeHostFrameApi(hostFrameApi: HostFrameApi): void;
  registerUiLocaleListener(
    listener: (locale: UiLocale) => void,
  ): Promise<() => void>;
  registerUiAppearanceListener(
    listener: (appearance: UiAppearance) => void,
  ): Promise<() => void>;
  toJSON(): string;
} & Api &
  TopFrameApi;

export interface SavedEditorView {
  arenaId: string;
  arenaType: "custom" | "page" | "component";
  frameUuid: string | null;
  scale: number;
  scroll: { x: number; y: number };
  canvasPadding: { x: number; y: number };
}

export interface TopFrameApi {
  componentReuse(request: ComponentReuseCommand): Promise<unknown>;
  openDesktopBrowser(): Promise<void>;
  openDesktopPreview(url: string): Promise<void>;
  registerCanvasScript(code: string): Promise<string | null>;
  exportLayers(payload: LayerExportPayload): Promise<LayerExportResult>;
  cancelLayerExport(requestId: string): Promise<boolean>;
  subscribeLayerExportProgress(
    listener: (progress: LayerExportProgress) => void,
  ): Promise<() => void>;
  getSavedEditorView(projectId: string): Promise<SavedEditorView | null>;
  openDesktopDrafts(userId: string, projectId: string, branchId: string | null): Promise<DesktopDraftSession | null>;
  readDesktopDraft(handle: string, id: string): Promise<DesktopDraft | null>;
  writeDesktopDraft(handle: string, draftJson: string): Promise<void>;
  removeDesktopDraft(handle: string, id: string, sequence: number): Promise<boolean>;
  copyDesktopDraft(handle: string, id: string): Promise<ProjectId>;
  setStudioReady(): Promise<void>;
  setStudioError(error: string): Promise<void>;
  pushLocation(path?: string, query?: string, hash?: string): void;
  replaceLocation(path?: string, query?: string, hash?: string): void;
  registerLocationListener(listener: Listener): () => void;

  setPrimitiveValues(vals: {
    revisionNum: number;
    isLocalizationEnabled: boolean;
    defaultPageRoleId: string | null | undefined;
    localizationScheme: LocalizationConfig | undefined;
  }): Promise<void>;

  // The object states we send separately because, whenever setting them, the
  // component will re-render (because it will be a new object instance) even if
  // the value hasn't changed.
  setLatestPublishedVersionData(
    data: { revisionId: string; version: string } | undefined,
  ): Promise<void>;
  setActivatedBranch(branch: ApiBranch | undefined): Promise<void>;

  pickDataSource(opts: {
    sourceType?: DataSourceType;
    existingSourceId: string | undefined;
    readOpsOnly?: boolean;
  }): Promise<{ sourceId: string } | undefined | "CANCELED">;

  getCurrentTeam(): Promise<ApiTeam | undefined>;
  canEditProjectUiConfig(): Promise<boolean>;

  promptBilling(): Promise<void>;

  setDocumentTitle(val: string): Promise<void>;
  setDesktopTitleBarDragRegions(
    regions: { left: number; top: number; width: number; height: number }[],
  ): Promise<void>;
  setShowPublishModal(val: boolean): Promise<void>;
  setKeepPublishModalOpen(val: boolean): Promise<void>;
  setMergeModalContext(val: MergeModalContext | undefined): Promise<void>;
  setShowShareModal(val: boolean): Promise<void>;
  setShowProjectNameModal(val: boolean): Promise<void>;
  setShowCloneProjectModal(val: boolean): Promise<void>;
  setShowHostModal(val: boolean): Promise<void>;
  setShowLocalizationModal(val: boolean): Promise<void>;
  setShowUiConfigModal(val: boolean): Promise<void>;
  showRegenerateSecretTokenModal(): Promise<void>;
  setShowUpsellForm(val: TopBarPromptBillingArgs | undefined): Promise<void>;
  setShowAppAuthModal(val: boolean): Promise<void>;
  setStudioModalOpen(val: boolean): Promise<void>;
  setOnboardingTour(val: TopFrameTourState): Promise<void>;
  setAiPanelOpen(open: boolean): Promise<void>;
  subscribeAiSession(
    projectId: string,
    listener: (snapshot: AiSessionSnapshot) => void,
  ): Promise<() => void>;
  updateAiSession(projectId: string, action: AiSessionAction): Promise<void>;
  downloadAiAttachment(
    projectId: string,
    fileId: string,
    name: string,
  ): Promise<void>;
  getLocalAiStatus(projectId: string): Promise<LocalAiStatus>;
  getLocalAiModels(projectId: string): Promise<LocalAiModel[]>;
  setLocalAiContext(
    context:
      import("@/wab/shared/copilot/local-edit").LocalAiContext | undefined,
  ): Promise<void>;
  onFrameInteraction(event: FrameInteraction): Promise<void>;
  onFileDragEventInHost(event: RemoteFileDragEvent): Promise<void>;
  setEditorViewMenuState(state: EditorViewMenuState): Promise<void>;
}

export type TopFrameApiArgs<Method extends keyof TopFrameApi> = Parameters<
  TopFrameApi[Method]
>[0];
export type TopFrameApiReturnType<Method extends keyof TopFrameApi> =
  ReturnType<TopFrameApi[Method]>;
export type TopFrameApiResolveType<Method extends keyof TopFrameApi> = (
  result: Awaited<ReturnType<TopFrameApi[Method]>>,
) => void;
