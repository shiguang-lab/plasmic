import type { ProjectId, TeamId } from "@/wab/shared/ApiSchema";
import { PLEXUS_STORAGE_KEY } from "@/wab/shared/insertables";

// TODO: Make this a bit higher level in the future.
// This allows us to hide the keys completely and enforce the storage type too.
// class LocalStorage {
//   getSomePref(): string;
//   setSomePref(value: string): void;
// }

export type LocalStorageKey =
  | "codegenType"
  | "githubState"
  | "githubToken"
  | "plasmic-sso-email"
  | "plasmic.copilot.dialog-position"
  | `copy/${ProjectId}`
  | `plasmic.focused.${ProjectId}`
  | `plasmic.full-page-height.${ProjectId}`
  | `plasmic.arena-viewports.${ProjectId}`
  | `plasmic.free-trial.${TeamId}`
  | `plasmic.load-cache.${string}`
  | `plasmic.tours.${ProjectId}`
  | `${typeof PLEXUS_STORAGE_KEY}.${ProjectId}`
  | `${typeof loggedAppUserStorageKey}.${ProjectId}`;

export const codegenTypeKey: LocalStorageKey = "codegenType";

export const githubStateKey: LocalStorageKey = "githubState";

export const githubTokenKey: LocalStorageKey = "githubToken";

export const ssoEmailKey: LocalStorageKey = "plasmic-sso-email";

export const copilotDialogPositionKey: LocalStorageKey =
  "plasmic.copilot.dialog-position";

export const copyFromProjectKey = (projectId: ProjectId): LocalStorageKey =>
  `copy/${projectId}`;

export const focusPreferenceKey = (projectId: ProjectId): LocalStorageKey =>
  `plasmic.focused.${projectId}`;

/** Per-user canvas view preference; never stored in the project. */
export const fullPageHeightKey = (projectId: ProjectId): LocalStorageKey =>
  `plasmic.full-page-height.${projectId}`;

/** Per-user persisted viewport snapshot for each arena; never stored in the project. */
export const arenaViewportsKey = (projectId: ProjectId): LocalStorageKey =>
  `plasmic.arena-viewports.${projectId}`;

export const tourSeenForProjectKey = (projectId: ProjectId): LocalStorageKey =>
  `plasmic.tours.${projectId}`;

const loggedAppUserStorageKey = "view-as.logged-app-user";

export const storageViewAsKey = (appId: ProjectId): LocalStorageKey =>
  `${loggedAppUserStorageKey}.${appId}`;

export const freeTrialKey = (teamId: TeamId): LocalStorageKey =>
  `plasmic.free-trial.${teamId}`;

export const loadCacheKey = (key: string): LocalStorageKey =>
  `plasmic.load-cache.${key}`;

export const plexusKey = (projectId: ProjectId): LocalStorageKey =>
  `${PLEXUS_STORAGE_KEY}.${projectId}`;
