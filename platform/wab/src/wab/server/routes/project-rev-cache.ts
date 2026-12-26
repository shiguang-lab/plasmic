import { createHash } from "crypto";

const MAX_VERIFIED_CLEAN_REVS = 200;

export interface RawRevFingerprintInput {
  revId: string;
  revision: number;
  branchId: string | undefined;
  modelVersion: number;
  hostlessDataVersion: number;
  lastBundleVersion: string;
  autoUpgradeHostless?: boolean;
  hostLessWorkspaceId?: string;
  data: string;
}

export interface VerifiedCleanRevEntry {
  directDeps: readonly string[];
  fingerprint: string;
}

const verifiedCleanRevs = new Map<string, VerifiedCleanRevEntry>();

function feed(hash: ReturnType<typeof createHash>, value: string) {
  hash.update(String(value.length));
  hash.update(":");
  hash.update(value);
  hash.update(";");
}

/**
 * Computes a collision-resistant fingerprint covering revision identity,
 * branch, runtime schema/bundle/hostless versions, and raw serialized data.
 * Avoids JSON.parse so the server can validate an unchanged revision in linear time.
 */
export function computeRawRevFingerprint(input: RawRevFingerprintInput): string {
  const hash = createHash("sha256");
  feed(hash, "rev-v1");
  feed(hash, input.revId);
  feed(hash, String(input.revision));
  feed(hash, input.branchId ?? "main");
  feed(hash, String(input.modelVersion));
  feed(hash, String(input.hostlessDataVersion));
  feed(hash, input.lastBundleVersion);
  feed(hash, input.autoUpgradeHostless ? "1" : "0");
  feed(hash, input.hostLessWorkspaceId ?? "");
  feed(hash, input.data);
  return hash.digest("hex");
}

export function getVerifiedCleanRev(rawFingerprint: string): VerifiedCleanRevEntry | undefined {
  const entry = verifiedCleanRevs.get(rawFingerprint);
  if (!entry) {
    return undefined;
  }
  // Refresh LRU order.
  verifiedCleanRevs.delete(rawFingerprint);
  verifiedCleanRevs.set(rawFingerprint, entry);
  return entry;
}

export function setVerifiedCleanRev(rawFingerprint: string, entry: VerifiedCleanRevEntry) {
  if (verifiedCleanRevs.has(rawFingerprint)) {
    verifiedCleanRevs.delete(rawFingerprint);
  }
  verifiedCleanRevs.set(rawFingerprint, entry);
  while (verifiedCleanRevs.size > MAX_VERIFIED_CLEAN_REVS) {
    const oldest = verifiedCleanRevs.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    verifiedCleanRevs.delete(oldest);
  }
}

export function clearVerifiedCleanRevsCache() {
  verifiedCleanRevs.clear();
}

export function omitRevisionData<T extends Record<string, any>>(rev: T): Omit<T, "data"> {
  const plain = typeof rev.toJSON === "function" ? rev.toJSON() : { ...rev };
  delete plain.data;
  return plain;
}
