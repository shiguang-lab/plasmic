import { BundleMigrationType } from "@/wab/server/db/bundle-migration-utils";
import { BundledMigrationFn } from "@/wab/server/db/BundleMigrator";

const PAGE_OVERVIEW_ARENA_NAME = "Pages overview";

type RawInst = Record<string, any>;

function getRefIid(val: unknown): string | undefined {
  return val && typeof val === "object" && "__ref" in val
    ? String((val as { __ref: unknown }).__ref)
    : undefined;
}

function getFrameComponentIid(
  map: Record<string, RawInst>,
  frame: RawInst | undefined,
): string | undefined {
  if (!frame || frame.__type !== "ArenaFrame") {
    return undefined;
  }
  const containerIid = getRefIid(frame.container);
  const container = containerIid ? map[containerIid] : undefined;
  return container ? getRefIid(container.component) : undefined;
}

function collectGridFrameIids(
  map: Record<string, RawInst>,
  gridVal: unknown,
  out: string[],
) {
  const gridIid = getRefIid(gridVal);
  const grid = gridIid ? map[gridIid] : undefined;
  const rows = Array.isArray(grid?.rows) ? grid.rows : [];
  for (const rowRef of rows) {
    const rowIid = getRefIid(rowRef);
    const row = rowIid ? map[rowIid] : undefined;
    const cols = Array.isArray(row?.cols) ? row.cols : [];
    for (const colRef of cols) {
      const colIid = getRefIid(colRef);
      const col = colIid ? map[colIid] : undefined;
      const frameIid = getRefIid(col?.frame);
      const frame = frameIid ? map[frameIid] : undefined;
      if (frame && frame.__type === "ArenaFrame" && frameIid) {
        out.push(frameIid);
      }
    }
  }
}

function pickMatchingFrameIid(
  map: Record<string, RawInst>,
  frame: RawInst,
  candidateIids: string[],
): string | undefined {
  if (candidateIids.length === 0) {
    return undefined;
  }
  const width = typeof frame.width === "number" ? frame.width : 0;
  let bestIid = candidateIids[0];
  let bestDiff = Infinity;
  for (const iid of candidateIids) {
    const candidate = map[iid];
    const cw = typeof candidate?.width === "number" ? candidate.width : 0;
    const diff = Math.abs(cw - width);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIid = iid;
    }
  }
  return bestIid;
}

export const migrate: BundledMigrationFn = async (bundle) => {
  const map = bundle.map as Record<string, RawInst>;

  // Default sourceFrame to null for every ArenaFrame.
  for (const inst of Object.values(map)) {
    if (inst.__type === "ArenaFrame") {
      inst["sourceFrame"] ??= null;
    }
  }

  // Index PageArena frames by page Component iid.
  const pageFramesByComp = new Map<string, string[]>();
  for (const inst of Object.values(map)) {
    if (inst.__type !== "PageArena") {
      continue;
    }
    const compIid = getRefIid(inst.component);
    if (!compIid) {
      continue;
    }
    const frameIids: string[] = [];
    collectGridFrameIids(map, inst.matrix, frameIids);
    collectGridFrameIids(map, inst.customMatrix, frameIids);
    if (frameIids.length > 0) {
      pageFramesByComp.set(compIid, frameIids);
    }
  }

  // Link business-group page frames first (preserving custom sizes onto canonical
  // targets if not yet claimed), then link Pages overview frames to the same target.
  const businessTargetByComp = new Map<string, string>();
  const claimedTargets = new Set<string>();
  const arenas = Object.values(map).filter(
    (inst) => inst.__type === "Arena" && Array.isArray(inst.children),
  );
  const businessArenas = arenas.filter(
    (arena) => arena.name !== PAGE_OVERVIEW_ARENA_NAME,
  );
  const overviewArenas = arenas.filter(
    (arena) => arena.name === PAGE_OVERVIEW_ARENA_NAME,
  );

  for (const arena of businessArenas) {
    for (const childRef of arena.children) {
      const frameIid = getRefIid(childRef);
      const frame = frameIid ? map[frameIid] : undefined;
      if (!frame || frame.__type !== "ArenaFrame" || !frameIid) {
        continue;
      }
      const compIid = getFrameComponentIid(map, frame);
      const comp = compIid ? map[compIid] : undefined;
      if (!comp || comp.__type !== "Component" || !comp.pageMeta) {
        continue;
      }
      const targetIid = pickMatchingFrameIid(
        map,
        frame,
        pageFramesByComp.get(compIid!) ?? [],
      );
      if (targetIid && targetIid !== frameIid) {
        const target = map[targetIid];
        if (!claimedTargets.has(targetIid) && target) {
          claimedTargets.add(targetIid);
          if (
            frame.widthMode === "hug" ||
            frame.heightMode === "hug" ||
            typeof frame.width === "number"
          ) {
            target.width = frame.width;
          }
          if (
            frame.widthMode === "hug" ||
            frame.heightMode === "hug" ||
            typeof frame.height === "number"
          ) {
            target.height = frame.height;
          }
          if (frame.widthMode === "hug" || frame.widthMode === "fixed") {
            target.widthMode = frame.widthMode;
          }
          if (frame.heightMode === "hug" || frame.heightMode === "fixed") {
            target.heightMode = frame.heightMode;
          }
        }
        frame.sourceFrame = { __ref: targetIid };
        if (!businessTargetByComp.has(compIid!)) {
          businessTargetByComp.set(compIid!, targetIid);
        }
      }
    }
  }

  for (const arena of overviewArenas) {
    for (const childRef of arena.children) {
      const frameIid = getRefIid(childRef);
      const frame = frameIid ? map[frameIid] : undefined;
      if (!frame || frame.__type !== "ArenaFrame" || !frameIid) {
        continue;
      }
      const compIid = getFrameComponentIid(map, frame);
      const comp = compIid ? map[compIid] : undefined;
      if (!comp || comp.__type !== "Component" || !comp.pageMeta) {
        continue;
      }
      const targetIid =
        businessTargetByComp.get(compIid!) ??
        pickMatchingFrameIid(map, frame, pageFramesByComp.get(compIid!) ?? []);
      if (targetIid && targetIid !== frameIid) {
        frame.sourceFrame = { __ref: targetIid };
      }
    }
  }
};

export const MIGRATION_TYPE: BundleMigrationType = "bundled";
