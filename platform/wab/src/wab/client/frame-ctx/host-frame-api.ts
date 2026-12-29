import type {
  MentionableResourceKind,
  MentionableResources,
} from "@/wab/client/components/copilot/resource-mention-utils";
import type { RemoteFileDragEvent } from "@/wab/client/file-drag/file-drag-monitor";
import {
  PublishResult,
  StudioAppUser,
} from "@/wab/client/studio-ctx/StudioCtx";
import {
  ApiBranch,
  ArenaRef,
  BranchId,
  CopilotChatOpenOpts,
} from "@/wab/shared/ApiSchema";
import { PkgVersionInfoMeta } from "@/wab/shared/SharedApi";
import type { AiOutputFormat, CopilotCaller } from "@/wab/shared/copilot/copilot-tool-types";
import { ChangeLogEntry, SemVerReleaseType } from "@/wab/shared/site-diffs";
import { LeftTabKey } from "@/wab/shared/ui-config-utils";
import type { PreviewPage } from "@plasmic-shared/preview";
import type {
  EditorViewMenuAction,
  EditorViewMenuState,
} from "@/wab/shared/desktop-view-menu";
import { ExtendedKeyboardEvent } from "mousetrap";

export type EditorFileActionInput =
  | { action: "importPen" }
  | { action: "importFigma"; file: { name: string; bytes: Uint8Array } }
  | { action: "exportSelection" };

export type HostFrameApi = {
  openCopilotChat(opts?: CopilotChatOpenOpts): Promise<void>;
  switchLeftTab(
    tabKey: LeftTabKey | undefined,
    opts?: { highlight?: boolean },
  ): Promise<void>;
  refreshSiteInfo(): Promise<void>;
  publishVersion(
    versionTags: string[],
    versionDesc: string,
    branchId: BranchId | undefined,
  ): Promise<PublishResult>;
  getPublishPages(): Promise<PreviewPage[]>;
  getLatestPublishedVersionId(): Promise<string | undefined>;
  getProjectReleases(opts?: {
    mainBranchOnly: boolean;
  }): Promise<PkgVersionInfoMeta[]>;
  calculateNextPublishVersion(): Promise<
    | {
        version: string;
        releaseType?: SemVerReleaseType;
        changeLog: ChangeLogEntry[];
      }
    | undefined
  >;
  focusOnWindow(): Promise<void>;
  forwardShortcut(
    e: Pick<
      ExtendedKeyboardEvent,
      "key" | "shiftKey" | "ctrlKey" | "metaKey" | "code" | "keyCode"
    >,
  ): Promise<void>;
  updateLocalizationProjectFlags(
    localization: boolean,
    keyScheme?: string,
    tagPrefix?: string,
  ): Promise<void>;
  switchToBranch(branch: ApiBranch | undefined): Promise<void>;
  mutateSWRKeys(keys: string[]): Promise<void>;
  getUsedRolesInProject(): Promise<{ component: string; roleId: string }[]>;
  setDefaultPageRoleId(roleId: string | null | undefined): Promise<void>;
  logAsAppUser(appUser: StudioAppUser): Promise<void>;
  handleBranchMerged(): Promise<void>;
  /** This helps execute an Copilot tool call in the HostFrame where StudioCtx is available */
  executeCopilotToolCall(
    toolName: string,
    toolArgs: Record<string, unknown>,
    outputFormat?: AiOutputFormat,
    caller?: CopilotCaller,
    requestId?: string,
  ): Promise<CopilotToolCallResult>;
  cancelCopilotToolCall(requestId: string): Promise<void>;
  clearCopilotCallerActivity(callerId: string): Promise<void>;
  readImageAssetSources(input: {
    assetUuids?: string[];
    cssVars?: string[];
    componentUuid?: string;
    type?: "picture" | "icon";
    all?: boolean;
  }): Promise<import("@/wab/shared/copilot/image-assets").ImageAssetSource[]>;
  /** Store the AI agent's preferred copilot tool output format on StudioCtx. */
  setPreferredAiOutputFormat(format: AiOutputFormat): Promise<void>;
  /** Resolves once the studio and its active canvas are ready. */
  waitForStudioReady(): Promise<void>;
  flushDesktopDraft(): Promise<boolean>;
  showDesktopDrafts(): Promise<void>;
  runEditorViewMenuAction(action: EditorViewMenuAction): Promise<EditorViewMenuState>;
  runEditorFileAction(input: EditorFileActionInput): Promise<{ handled: boolean }>;
  /**
   * Makes the studio read-only
   */
  blockChanges(): Promise<void>;
  listMentionableResources(): Promise<MentionableResources>;
  getCurrentArena(): Promise<ArenaRef | undefined>;
  /** Labels of `@<…>` mentions whose resource no longer exists. */
  findMissingMentions(text: string): Promise<string[]>;
  navigateToMentionedResource(
    kind: MentionableResourceKind,
    uuid: string,
  ): Promise<void>;
  onFileDragEventInTop(event: RemoteFileDragEvent): Promise<void>;
};

/** Structured error for copilot tool calls — Comlink-serializable. */
export type CopilotToolCallError = {
  message: string;
  type: "TOOL_NOT_FOUND" | "EXECUTION_FAILED";
  operationExecuted?: false;
};

/** Serializable result of a tool call execution (crosses TopFrame and HostFrame boundary via Comlink) */
export type CopilotToolCallResult =
  | {
      success: true;
      output: string;
    }
  | {
      success: false;
      error: CopilotToolCallError;
    };
