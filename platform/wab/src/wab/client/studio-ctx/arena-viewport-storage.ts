import { arenaViewportsKey } from "@/wab/client/LocalStorageKey";
import type { StudioViewportSnapshot } from "@/wab/client/studio-ctx/studio-arena-state";
import type { ProjectId } from "@/wab/shared/ApiSchema";
import {
  AnyArena,
  getArenaFrames,
  getArenaType,
  getArenaUuidOrName,
} from "@/wab/shared/Arenas";
import { Pt } from "@/wab/shared/geom";

interface PersistedArenaViewport {
  scale: number;
  scroll: { x: number; y: number };
  canvasPadding: { x: number; y: number };
  frameUuid?: string;
  updatedAt: number;
}

type PersistedArenaViewportMap = Record<string, PersistedArenaViewport>;

const MAX_PERSISTED_ARENA_VIEWPORTS = 64;

function canPersistArenaViewports(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    navigator.userAgent.includes("PlasmicDesktop/") &&
    !!window.localStorage
  );
}

function getArenaViewportStorageKey(
  arena: AnyArena,
  branchId: string | null | undefined,
): string {
  return `${branchId ?? "main"}:${getArenaType(arena)}:${getArenaUuidOrName(arena)}`;
}

function readMap(projectId: ProjectId): PersistedArenaViewportMap {
  try {
    const raw = window.localStorage.getItem(arenaViewportsKey(projectId));
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as PersistedArenaViewportMap)
      : {};
  } catch {
    return {};
  }
}

function isValidEntry(value: unknown): value is PersistedArenaViewport {
  if (!value || typeof value !== "object") {
    return false;
  }
  const entry = value as Partial<PersistedArenaViewport>;
  return (
    typeof entry.scale === "number" &&
    Number.isFinite(entry.scale) &&
    entry.scale > 0 &&
    !!entry.scroll &&
    typeof entry.scroll.x === "number" &&
    Number.isFinite(entry.scroll.x) &&
    typeof entry.scroll.y === "number" &&
    Number.isFinite(entry.scroll.y) &&
    !!entry.canvasPadding &&
    typeof entry.canvasPadding.x === "number" &&
    Number.isFinite(entry.canvasPadding.x) &&
    typeof entry.canvasPadding.y === "number" &&
    Number.isFinite(entry.canvasPadding.y)
  );
}

export function readArenaViewport(
  projectId: ProjectId,
  branchId: string | null | undefined,
  arena: AnyArena,
): StudioViewportSnapshot | undefined {
  if (!canPersistArenaViewports()) {
    return undefined;
  }
  const entry = readMap(projectId)[getArenaViewportStorageKey(arena, branchId)];
  if (!isValidEntry(entry)) {
    return undefined;
  }
  const focusedArenaFrame = entry.frameUuid
    ? getArenaFrames(arena).find((frame) => frame.uuid === entry.frameUuid)
    : undefined;
  return {
    focusedArenaFrame,
    scale: entry.scale,
    scroll: new Pt(entry.scroll.x, entry.scroll.y),
    canvasPadding: new Pt(entry.canvasPadding.x, entry.canvasPadding.y),
  };
}

export function writeArenaViewport(
  projectId: ProjectId,
  branchId: string | null | undefined,
  arena: AnyArena,
  snapshot: StudioViewportSnapshot,
  now = Date.now(),
): void {
  if (!canPersistArenaViewports()) {
    return;
  }
  if (
    !Number.isFinite(snapshot.scale) ||
    snapshot.scale <= 0 ||
    !Number.isFinite(snapshot.scroll.x) ||
    !Number.isFinite(snapshot.scroll.y) ||
    !Number.isFinite(snapshot.canvasPadding.x) ||
    !Number.isFinite(snapshot.canvasPadding.y)
  ) {
    return;
  }
  try {
    const map = readMap(projectId);
    map[getArenaViewportStorageKey(arena, branchId)] = {
      scale: snapshot.scale,
      scroll: { x: snapshot.scroll.x, y: snapshot.scroll.y },
      canvasPadding: {
        x: snapshot.canvasPadding.x,
        y: snapshot.canvasPadding.y,
      },
      ...(snapshot.focusedArenaFrame
        ? { frameUuid: snapshot.focusedArenaFrame.uuid }
        : {}),
      updatedAt: now,
    };
    const entries = Object.entries(map);
    if (entries.length > MAX_PERSISTED_ARENA_VIEWPORTS) {
      entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0));
      const trimmed: PersistedArenaViewportMap = Object.fromEntries(
        entries.slice(0, MAX_PERSISTED_ARENA_VIEWPORTS),
      );
      window.localStorage.setItem(
        arenaViewportsKey(projectId),
        JSON.stringify(trimmed),
      );
    } else {
      window.localStorage.setItem(
        arenaViewportsKey(projectId),
        JSON.stringify(map),
      );
    }
  } catch {
    // Ignore storage quota or access errors.
  }
}
