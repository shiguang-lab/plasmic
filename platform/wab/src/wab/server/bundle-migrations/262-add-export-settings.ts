import { BundleMigrationType } from "@/wab/server/db/bundle-migration-utils";
import { BundledMigrationFn } from "@/wab/server/db/BundleMigrator";

type RawInst = Record<string, any>;

const EXPORTABLE_TYPES = new Set([
  "ArenaFrame",
  "TplTag",
  "TplComponent",
  "TplSlot",
]);

export const migrate: BundledMigrationFn = async (bundle) => {
  const map = bundle.map as Record<string, RawInst>;
  for (const inst of Object.values(map)) {
    if (EXPORTABLE_TYPES.has(inst.__type)) {
      inst["exportSettings"] ??= null;
    }
  }
};

export const MIGRATION_TYPE: BundleMigrationType = "bundled";
