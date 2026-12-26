import { getActivatedVariantsForFrame, getFrameWidth } from "@/wab/shared/Arenas";
import { DEFAULT_MARGIN_FOR_NEW_FRAMES } from "@/wab/shared/canvas-constants";
import { assert, ensure, mkShortId } from "@/wab/shared/common";
import { isPageComponent } from "@/wab/shared/core/components";
import { tryExtractString } from "@/wab/shared/core/exprs";
import { collectPageNavigations } from "@/wab/shared/core/page-navigation";
import { isTplNamable, summarizeTpl } from "@/wab/shared/core/tpls";
import { Arena, Site } from "@/wab/shared/model/classes";
import {
  makeVariantComboSorter,
  sortedVariantSettingStack,
} from "@/wab/shared/variant-sort";

export function reorderArtboards(arena: Arena, frameUuids: string[]) {
  const byId = new Map(arena.children.map((frame) => [frame.uuid, frame]));
  assert(
    frameUuids.length === byId.size && new Set(frameUuids).size === byId.size,
    "Supply every frame in the group exactly once",
  );
  const ordered = frameUuids.map((id) =>
    ensure(byId.get(id), `Frame ${id} is outside group ${arena.name}`),
  );
  // Keep the group's top-left corner and use Studio's native spacing.
  let x = Math.min(...ordered.map((frame) => frame.left ?? 0));
  const y = Math.min(...ordered.map((frame) => frame.top ?? 0));
  for (const frame of ordered) {
    frame.left = x;
    frame.top = y;
    x += getFrameWidth(frame) + DEFAULT_MARGIN_FOR_NEW_FRAMES;
  }
  if (ordered.some((frame, index) => frame !== arena.children[index])) {
    arena.children = ordered;
  }
}

export const FLOW_CONNECTORS_METADATA_KEY = "flowConnectors";

export interface CanvasFlowConnector {
  id: string;
  sourceFrameUuid: string;
  sourceElementUuid?: string;
  targetFrameUuid: string;
  label?: string;
}

function writeArenaConnectors(arena: Arena, connectors: CanvasFlowConnector[]) {
  const nextMeta = { ...(arena.metadata ?? {}) };
  if (connectors.length === 0) {
    delete nextMeta[FLOW_CONNECTORS_METADATA_KEY];
  } else {
    nextMeta[FLOW_CONNECTORS_METADATA_KEY] = JSON.stringify(connectors);
  }
  arena.metadata = Object.keys(nextMeta).length > 0 ? nextMeta : undefined;
}

export function readArenaConnectors(arena: Arena): CanvasFlowConnector[] {
  const raw = arena.metadata?.[FLOW_CONNECTORS_METADATA_KEY];
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const validFrames = new Set(arena.children.map((frame) => frame.uuid));
    return parsed.filter(
      (item): item is CanvasFlowConnector =>
        !!item &&
        typeof item === "object" &&
        typeof item.id === "string" &&
        typeof item.sourceFrameUuid === "string" &&
        typeof item.targetFrameUuid === "string" &&
        validFrames.has(item.sourceFrameUuid) &&
        validFrames.has(item.targetFrameUuid) &&
        item.sourceFrameUuid !== item.targetFrameUuid,
    );
  } catch {
    return [];
  }
}

export function addArenaConnector(
  arena: Arena,
  input: {
    sourceFrameUuid: string;
    sourceElementUuid?: string;
    targetFrameUuid: string;
    label?: string;
  },
): CanvasFlowConnector {
  const frameIds = new Set(arena.children.map((frame) => frame.uuid));
  assert(
    frameIds.has(input.sourceFrameUuid),
    `Source frame ${input.sourceFrameUuid} is outside group ${arena.name}`,
  );
  assert(
    frameIds.has(input.targetFrameUuid),
    `Target frame ${input.targetFrameUuid} is outside group ${arena.name}`,
  );
  assert(
    input.sourceFrameUuid !== input.targetFrameUuid,
    "Connector source and target frames must be different",
  );
  const label = input.label?.trim() || undefined;
  const connector: CanvasFlowConnector = {
    id: mkShortId(),
    sourceFrameUuid: input.sourceFrameUuid,
    ...(input.sourceElementUuid ? { sourceElementUuid: input.sourceElementUuid } : {}),
    targetFrameUuid: input.targetFrameUuid,
    ...(label ? { label } : {}),
  };
  const existing = readArenaConnectors(arena);
  writeArenaConnectors(arena, [...existing, connector]);
  return connector;
}

export function updateArenaConnector(
  arena: Arena,
  connectorId: string,
  patch: {
    label?: string;
    targetFrameUuid?: string;
    sourceElementUuid?: string | null;
  },
): CanvasFlowConnector {
  const existing = readArenaConnectors(arena);
  const index = existing.findIndex((item) => item.id === connectorId);
  assert(index >= 0, `Connector ${connectorId} not found in group ${arena.name}`);
  const current = existing[index];
  const nextTarget = patch.targetFrameUuid ?? current.targetFrameUuid;
  assert(
    arena.children.some((frame) => frame.uuid === nextTarget),
    `Target frame ${nextTarget} is outside group ${arena.name}`,
  );
  assert(
    current.sourceFrameUuid !== nextTarget,
    "Connector source and target frames must be different",
  );
  const nextLabel =
    patch.label !== undefined ? patch.label.trim() || undefined : current.label;
  const nextElement =
    patch.sourceElementUuid === null
      ? undefined
      : patch.sourceElementUuid ?? current.sourceElementUuid;
  const updated: CanvasFlowConnector = {
    id: current.id,
    sourceFrameUuid: current.sourceFrameUuid,
    ...(nextElement ? { sourceElementUuid: nextElement } : {}),
    targetFrameUuid: nextTarget,
    ...(nextLabel ? { label: nextLabel } : {}),
  };
  const next = [...existing];
  next[index] = updated;
  writeArenaConnectors(arena, next);
  return updated;
}

export function deleteArenaConnector(arena: Arena, connectorId: string): boolean {
  const existing = readArenaConnectors(arena);
  const next = existing.filter((item) => item.id !== connectorId);
  if (next.length === existing.length) {
    return false;
  }
  writeArenaConnectors(arena, next);
  return true;
}

export function readCanvasFlow(site: Site, arena: Arena) {
  const pages = site.components.filter(isPageComponent);
  const groupPages = new Set(
    arena.children
      .map((frame) => frame.container.component)
      .filter(isPageComponent),
  );
  const inbound = new Set<string>();
  const frames = arena.children.map((frame) => {
    const source = frame.container.component;
    return {
      frameUuid: frame.uuid,
      componentUuid: source.uuid,
      name: source.name || frame.name,
      path: source.pageMeta?.path ?? null,
    };
  });
  const links = arena.children.flatMap((frame) => {
    const source = frame.container.component;
    if (!isPageComponent(source)) {
      return [];
    }
    const variants = [...getActivatedVariantsForFrame(site, frame)];
    const sorter = makeVariantComboSorter(site, source);
    const navigations = collectPageNavigations(source, pages, (tpl) =>
      sortedVariantSettingStack(tpl.vsettings, variants, sorter),
    );
    return navigations.map((link) => {
      const target = link.target;
      const inGroup =
        !!target && isPageComponent(target) && groupPages.has(target);
      if (target && inGroup && source !== target) {
        inbound.add(target.uuid);
      }
      return {
        sourceFrameUuid: frame.uuid,
        sourcePageUuid: source.uuid,
        sourcePageName: source.name,
        elementUuid: link.tpl.uuid,
        elementName:
          (isTplNamable(link.tpl) && link.tpl.name) || summarizeTpl(link.tpl),
        event: link.event,
        property: link.prop,
        conditional: link.conditional,
        kind: link.kind,
        destination:
          tryExtractString(link.destination) ?? target?.pageMeta?.path ?? null,
        target: target
          ? { pageUuid: target.uuid, name: target.name, inGroup }
          : null,
      };
    });
  });
  return {
    canvasName: arena.name,
    frames,
    links,
    connectors: readArenaConnectors(arena),
    pagesWithoutInbound: [...groupPages]
      .filter((page) => !inbound.has(page.uuid))
      .map((page) => ({ pageUuid: page.uuid, name: page.name })),
  };
}
