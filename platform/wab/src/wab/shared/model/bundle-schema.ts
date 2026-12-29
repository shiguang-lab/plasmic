import { modelSchemaHash } from "@/wab/shared/model/classes-metas";

// Wire schema protocol constants.
// Temporary cross-version shims are tracked with cleanup dates in
// docs/schema-compatibility-registry.md.
// - BREAKING_SCHEMA_VERSION only increments on breaking model changes (type
//   changes, field deletions/renames, or new __type classes old clients cannot
//   instantiate). Additive optional fields do NOT bump it.
// - Legacy clients (< protocol 2) still check exact modelSchemaHash and
//   bundleVersion, so the server projects responses to LEGACY_261_* and merges
//   preserved post-261 optional fields on save.
export const WIRE_PROTOCOL_HEADER = "x-plasmic-schema-protocol";
export const CURRENT_WIRE_PROTOCOL = 2;
export const BREAKING_SCHEMA_VERSION = 1;
export const LEGACY_261_BUNDLE_VERSION = "261-add-arena-frame-source-frame";
export const LEGACY_261_SCHEMA_HASH = -1060402839;

// Migration 259 only adds the optional Arena.metadata map, migration 260
// only adds optional ArenaFrame.widthMode / heightMode fields, and migration
// 262 only adds optional ArenaFrame.exportSettings / TplNode.exportSettings
// fields. Match exact schemas so later model changes still require an updated
// client or server.
const exportSettingsSchema = 565618103;
const arenaFrameSourceFrameSchema = LEGACY_261_SCHEMA_HASH;
const arenaFrameSizeModesSchema = 189249733;
const arenaMetadataSchema = 2004003986;
const schema258 = 639587200;

export const FIELDS_ADDED_AFTER_261: Readonly<
  Record<string, readonly string[]>
> = {
  ArenaFrame: ["exportSettings"],
  TplTag: ["exportSettings"],
  TplComponent: ["exportSettings"],
  TplSlot: ["exportSettings"],
};

export function clientSupportsWireProtocol2(value: unknown): boolean {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw == null || raw === "") {
    return false;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= CURRENT_WIRE_PROTOCOL;
}

export function stripFieldsAddedAfter261FromRecord(record: Record<string, any>) {
  const fields = FIELDS_ADDED_AFTER_261[record?.__type];
  if (!fields) {
    return false;
  }
  let changed = false;
  for (const field of fields) {
    if (field in record) {
      delete record[field];
      changed = true;
    }
  }
  return changed;
}

export function projectBundleForLegacy261(rawData: string): string {
  const parsed = JSON.parse(rawData);
  if (!parsed || typeof parsed !== "object") {
    return rawData;
  }
  let changed = false;
  if (parsed.map && typeof parsed.map === "object") {
    for (const iid of Object.keys(parsed.map)) {
      const record = parsed.map[iid];
      if (record && typeof record === "object") {
        if (stripFieldsAddedAfter261FromRecord(record)) {
          changed = true;
        }
      }
    }
  }
  const hasNewerVersion =
    typeof parsed.version === "string" &&
    parseInt(parsed.version, 10) >= 262;
  if (hasNewerVersion) {
    parsed.version = LEGACY_261_BUNDLE_VERSION;
    changed = true;
  }
  return changed ? JSON.stringify(parsed) : rawData;
}

export function preserveFieldsAddedAfter261(
  existingBundle: { map?: Record<string, any> },
  incomingBundle: { map?: Record<string, any> },
): void {
  const existingMap = existingBundle.map;
  const incomingMap = incomingBundle.map;
  if (!existingMap || !incomingMap) {
    return;
  }
  for (const iid of Object.keys(incomingMap)) {
    const incomingInst = incomingMap[iid];
    const existingInst = existingMap[iid];
    if (
      !incomingInst ||
      !existingInst ||
      incomingInst.__type !== existingInst.__type
    ) {
      continue;
    }
    const fields = FIELDS_ADDED_AFTER_261[incomingInst.__type];
    if (!fields) {
      continue;
    }
    for (const field of fields) {
      if (!(field in incomingInst) && field in existingInst) {
        incomingInst[field] = existingInst[field];
      }
    }
  }
}

export function getBundleSchemaHash(version: string) {
  if (
    (modelSchemaHash as number) === exportSettingsSchema &&
    version === LEGACY_261_BUNDLE_VERSION
  ) {
    return arenaFrameSourceFrameSchema;
  }
  if ((modelSchemaHash as number) === arenaFrameSizeModesSchema) {
    if (version === "259-add-arena-metadata") {
      return arenaMetadataSchema;
    }
    if (version === "258-add-page-href-encode") {
      return schema258;
    }
  }
  return modelSchemaHash;
}

export function supportsArenaMetadata(version: string) {
  return !(parseInt(version, 10) < 259);
}

export function supportsArenaFrameSizeModes(version: string) {
  return !(parseInt(version, 10) < 260);
}

export function supportsExportSettings(version: string) {
  return !(parseInt(version, 10) < 262);
}
