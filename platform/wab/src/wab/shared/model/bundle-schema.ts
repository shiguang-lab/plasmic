import { modelSchemaHash } from "@/wab/shared/model/classes-metas";

// Migration 259 only adds the optional Arena.metadata map, and migration 260
// only adds optional ArenaFrame.widthMode / heightMode fields. Match exact
// schemas so later model changes still require an updated client or server.
const arenaFrameSizeModesSchema = 189249733;
const arenaMetadataSchema = 2004003986;
const schema258 = 639587200;

export function getBundleSchemaHash(version: string) {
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
