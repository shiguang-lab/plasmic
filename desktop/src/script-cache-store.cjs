const { createHash, randomBytes, timingSafeEqual } = require("node:crypto");

const SCRIPT_CACHE_PREFIX = "/__desktop_script_cache/";
const MAX_ENTRIES = 16;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_SINGLE_BYTES = 20 * 1024 * 1024;

let sessionToken = randomBytes(32).toString("hex");
let totalBytes = 0;
/** Insertion-ordered LRU map: digest -> Buffer */
const entries = new Map();

function safeTokenEqual(candidate, expected) {
  if (candidate.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(Buffer.from(candidate, "utf8"), Buffer.from(expected, "utf8"));
}

function evictOverflow() {
  while (entries.size > MAX_ENTRIES || totalBytes > MAX_BYTES) {
    const oldestKey = entries.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    const oldest = entries.get(oldestKey);
    entries.delete(oldestKey);
    totalBytes -= oldest ? oldest.byteLength : 0;
  }
}

function registerScriptCache(code) {
  if (typeof code !== "string" || code.length === 0) {
    return null;
  }
  const buffer = Buffer.from(code, "utf8");
  if (buffer.byteLength > MAX_SINGLE_BYTES) {
    return null;
  }
  const digest = createHash("sha256").update(buffer).digest("hex");
  const existing = entries.get(digest);
  if (existing) {
    entries.delete(digest);
    entries.set(digest, existing);
  } else {
    entries.set(digest, buffer);
    totalBytes += buffer.byteLength;
    evictOverflow();
  }
  return {
    digest,
    bytes: buffer.byteLength,
    path: `${SCRIPT_CACHE_PREFIX}${sessionToken}/${digest}.js`,
  };
}

function parseScriptCacheRequest(pathname) {
  if (
    typeof pathname !== "string" ||
    !pathname.startsWith(SCRIPT_CACHE_PREFIX) ||
    !pathname.endsWith(".js")
  ) {
    return undefined;
  }
  const rest = pathname.slice(SCRIPT_CACHE_PREFIX.length, -".js".length);
  const slash = rest.indexOf("/");
  if (slash <= 0 || rest.indexOf("/", slash + 1) !== -1) {
    return undefined;
  }
  const token = rest.slice(0, slash);
  const digest = rest.slice(slash + 1);
  if (!/^[a-f0-9]{64}$/.test(token) || !/^[a-f0-9]{64}$/.test(digest)) {
    return undefined;
  }
  if (!safeTokenEqual(token, sessionToken)) {
    return undefined;
  }
  return digest;
}

function getScriptCache(digest) {
  const buffer = entries.get(digest);
  if (!buffer) {
    return undefined;
  }
  // Refresh LRU order.
  entries.delete(digest);
  entries.set(digest, buffer);
  return buffer;
}

function clearScriptCache() {
  entries.clear();
  totalBytes = 0;
  sessionToken = randomBytes(32).toString("hex");
}

function getScriptCacheStats() {
  return { count: entries.size, totalBytes };
}

module.exports = {
  SCRIPT_CACHE_PREFIX,
  MAX_ENTRIES,
  MAX_BYTES,
  MAX_SINGLE_BYTES,
  registerScriptCache,
  parseScriptCacheRequest,
  getScriptCache,
  clearScriptCache,
  getScriptCacheStats,
};
