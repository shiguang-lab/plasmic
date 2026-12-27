const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createAssetHandler } = require("../src/asset-handler.cjs");
const {
  MAX_ENTRIES,
  clearScriptCache,
  getScriptCache,
  getScriptCacheStats,
  parseScriptCacheRequest,
  registerScriptCache,
} = require("../src/script-cache-store.cjs");
const config = require("../desktop.config.json");

let root;
let handler;

beforeEach(async () => {
  clearScriptCache();
  root = await fs.mkdtemp(path.join(os.tmpdir(), "desktop-script-cache-test-"));
  handler = createAssetHandler({
    root,
    ...config,
    remoteFetch: async () => {
      throw new Error("Script cache must never fall back to remote network");
    },
  });
});

afterEach(async () => {
  clearScriptCache();
  await fs.rm(root, { recursive: true, force: true });
});

test("serves registered scripts with private cache headers on GET and HEAD", async () => {
  const code = "window.__testLib = 'hello';";
  const entry = registerScriptCache(code);
  assert.ok(entry);
  assert.equal(entry.bytes, Buffer.byteLength(code));

  const getRes = await handler(new Request(`${config.canvasOrigin}${entry.path}`));
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get("Content-Type"), "application/javascript; charset=utf-8");
  assert.equal(getRes.headers.get("Content-Length"), String(Buffer.byteLength(code)));
  assert.equal(getRes.headers.get("Cache-Control"), "private, max-age=3600");
  assert.equal(getRes.headers.get("X-Plasmic-Desktop-Asset"), "local-script-cache");
  assert.equal(await getRes.text(), code);

  const headRes = await handler(new Request(`${config.canvasOrigin}${entry.path}`, { method: "HEAD" }));
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get("Content-Length"), String(Buffer.byteLength(code)));
  assert.equal(await headRes.text(), "");
});

test("rejects non-GET/HEAD methods, malformed paths, and stale tokens after clearScriptCache", async () => {
  const entry = registerScriptCache("window.x = 1;");
  assert.ok(entry);

  const postRes = await handler(new Request(`${config.canvasOrigin}${entry.path}`, { method: "POST" }));
  assert.equal(postRes.status, 405);

  assert.equal(parseScriptCacheRequest("/__desktop_script_cache/not-a-token/abc.js"), undefined);
  assert.equal(parseScriptCacheRequest(`/__desktop_script_cache/${"0".repeat(64)}/${"a".repeat(64)}.js`), undefined);

  const badRes = await handler(new Request(`${config.canvasOrigin}/__desktop_script_cache/${"0".repeat(64)}/${"a".repeat(64)}.js`));
  assert.equal(badRes.status, 404);

  // Rotating sessionToken on clear invalidates previous URLs immediately.
  clearScriptCache();
  assert.equal(getScriptCacheStats().count, 0);
  const staleRes = await handler(new Request(`${config.canvasOrigin}${entry.path}`));
  assert.equal(staleRes.status, 404);
});

test("deduplicates identical scripts and evicts oldest entries past MAX_ENTRIES", () => {
  const first = registerScriptCache("window.lib0 = 0;");
  const dup = registerScriptCache("window.lib0 = 0;");
  assert.equal(first.path, dup.path);
  assert.equal(getScriptCacheStats().count, 1);

  for (let i = 1; i <= MAX_ENTRIES; i++) {
    registerScriptCache(`window.lib${i} = ${i};`);
  }
  assert.equal(getScriptCacheStats().count, MAX_ENTRIES);
  // First entry should have been evicted.
  assert.equal(getScriptCache(parseScriptCacheRequest(first.path)), undefined);
});
