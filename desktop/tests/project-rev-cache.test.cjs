const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ProjectRevCache } = require("../src/project-rev-cache.cjs");
const { DesktopWorkspace } = require("../src/workspace.cjs");

const ORIGIN = "https://studio.example";
const FP1 = "a".repeat(64);
const FP2 = "b".repeat(64);

test("ProjectRevCache round-trips, rejects corrupted files, enforces LRU, and clears", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rev-cache-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cache = new ProjectRevCache(dir, ORIGIN, { maxEntries: 2 });

  await cache.write({
    userId: "user-1", projectId: "p1", branchName: "main",
    revId: "r1", revision: 1, fingerprint: FP1, data: '{"x":1}',
  });
  const hit = await cache.read("p1", "main");
  assert.equal(hit.data, '{"x":1}');
  assert.equal(hit.fingerprint, FP1);

  await cache.write({
    userId: "user-1", projectId: "p2", branchName: "main",
    revId: "r2", revision: 1, fingerprint: FP2, data: '{"x":2}',
  });
  await cache.write({
    userId: "user-1", projectId: "p3", branchName: "main",
    revId: "r3", revision: 1, fingerprint: FP2, data: '{"x":3}',
  });
  // p1 was oldest and should be pruned.
  assert.equal(await cache.read("p1", "main"), undefined);
  assert.equal((await cache.read("p2", "main")).data, '{"x":2}');
  assert.equal((await cache.read("p3", "main")).data, '{"x":3}');

  // Tampering invalidates and removes the file.
  const p2File = cache.fileFor("p2", "main");
  const raw = fs.readFileSync(p2File);
  raw[raw.length - 2] ^= 0xff;
  fs.writeFileSync(p2File, raw);
  assert.equal(await cache.read("p2", "main"), undefined);
  assert.equal(fs.existsSync(p2File), false);

  await cache.clear();
  assert.equal(await cache.read("p3", "main"), undefined);

  // Stale write captured before clear() must not repopulate the cache after logout.
  const staleGen = cache.generation;
  await cache.clear();
  await cache.write({
    userId: "user-1", projectId: "p-stale", branchName: "main",
    revId: "r-stale", revision: 1, fingerprint: FP1, data: '{"stale":true}',
  }, staleGen);
  assert.equal(await cache.read("p-stale", "main"), undefined);
});

test("DesktopWorkspace reports depPkgsBytes from pkg.model and depPkgResourceCount", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-dep-metrics-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const workspace = new DesktopWorkspace(dir, ORIGIN);
  const url = `${ORIGIN}/projects/saved?branch=main`;
  const session = {
    fetch: async () => Response.json({
      project: { id: "saved" },
      rev: { id: "r1", revision: 1, data: "{}" },
      depPkgs: [
        { id: "d1", model: '{"a":1}' },
        { id: "d2", modelResourceId: "res-123" },
      ],
      startup: { projectId: "saved", branchName: "main", selfInfo: { user: { id: "u1" } } },
    }),
  };
  const pre = [];
  await workspace.startupUrl(session, (r) => pre.push(r), url);
  assert.equal(pre[0].metrics.depPkgCount, 2);
  assert.equal(pre[0].metrics.depPkgsBytes, '{"a":1}'.length);
  assert.equal(pre[0].metrics.depPkgResourceCount, 1);
  assert.deepEqual(pre[0].metrics.topDepPkgBytes, ['{"a":1}'.length]);
});

test("DesktopWorkspace reuses cached rev.data only on matching fingerprint and userId", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-rev-cache-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const workspace = new DesktopWorkspace(dir, ORIGIN);
  const url = `${ORIGIN}/projects/saved?branch=main`;

  const calls = [];
  // 1. Cold open: sends x-plasmic-rev-cache=1, receives full payload + fingerprint, caches it.
  const session1 = {
    fetch: async (href, options) => {
      calls.push({ url: new URL(href), headers: options.headers });
      return Response.json({
        project: { id: "saved" },
        rev: { id: "r1", revision: 10, data: '{"hello":"world"}' },
        revFingerprint: FP1,
        depPkgs: [],
        startup: { projectId: "saved", branchName: "main", selfInfo: { user: { id: "u1" } } },
      });
    },
  };
  const pre1 = [];
  assert.equal(await workspace.startupUrl(session1, (r) => pre1.push(r), url), url);
  assert.equal(calls[0].headers["x-plasmic-rev-cache"], "1");
  assert.equal(calls[0].headers["x-plasmic-cached-rev"], undefined);
  assert.equal(pre1[0].metrics.revCache, "miss");
  const data1 = await workspace.consumeStartupData("saved", "main");
  assert.equal(data1.rev.data, '{"hello":"world"}');
  await workspace.revCache.queue;

  // 2. Warm open: sends x-plasmic-cached-rev, server omits rev.data, client restores it.
  const session2 = {
    fetch: async (href, options) => {
      calls.push({ url: new URL(href), headers: options.headers });
      return Response.json({
        project: { id: "saved" },
        rev: { id: "r1", revision: 10 },
        revCached: true,
        revFingerprint: FP1,
        depPkgs: [],
        startup: { projectId: "saved", branchName: "main", selfInfo: { user: { id: "u1" } } },
      });
    },
  };
  const pre2 = [];
  assert.equal(await workspace.startupUrl(session2, (r) => pre2.push(r), url), url);
  assert.equal(calls[1].headers["x-plasmic-cached-rev"], FP1);
  assert.equal(pre2[0].metrics.revCache, "hit");
  const data2 = await workspace.consumeStartupData("saved", "main");
  assert.equal(data2.rev.data, '{"hello":"world"}');
  assert.equal(data2.revCached, undefined);

  // 3. Different userId rejects cached hit, clears ALL cached entries, and refetches full payload.
  await workspace.revCache.write({
    userId: "u1", projectId: "other-private-project", branchName: "main",
    revId: "r-other", revision: 1, fingerprint: FP2, data: '{"secret":true}',
  });
  let attempt = 0;
  const session3 = {
    fetch: async (href, options) => {
      const parsed = new URL(href);
      calls.push({ url: parsed, headers: options.headers });
      attempt++;
      if (attempt === 1) {
        return Response.json({
          project: { id: "saved" },
          rev: { id: "r1", revision: 10 },
          revCached: true,
          revFingerprint: FP1,
          depPkgs: [],
          startup: { projectId: "saved", branchName: "main", selfInfo: { user: { id: "u2" } } },
        });
      }
      assert.equal(options.headers["x-plasmic-cached-rev"], undefined);
      assert.equal(options.headers["x-plasmic-rev-cache"], "1");
      return Response.json({
        project: { id: "saved" },
        rev: { id: "r1", revision: 10, data: '{"user2":true}' },
        revFingerprint: FP1,
        depPkgs: [],
        startup: { projectId: "saved", branchName: "main", selfInfo: { user: { id: "u2" } } },
      });
    },
  };
  assert.equal(await workspace.startupUrl(session3, () => {}, url), url);
  const data3 = await workspace.consumeStartupData("saved", "main");
  assert.equal(data3.rev.data, '{"user2":true}');
  assert.equal(attempt, 2);
  await workspace.revCache.queue;
  // User 1's other cached project was wiped on userId mismatch.
  assert.equal(await workspace.revCache.read("other-private-project", "main"), undefined);
  // User 2's fresh response was written cleanly after the clear.
  assert.equal((await workspace.revCache.read("saved", "main")).userId, "u2");
});

test("ProjectRevCache read returns undefined while a queued clear is still pending", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rev-cache-pending-clear-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cache = new ProjectRevCache(dir, ORIGIN);
  await cache.write({
    userId: "u1", projectId: "p1", branchName: "main",
    revId: "r1", revision: 1, fingerprint: FP1, data: '{"old":true}',
  });

  // Block the queue so clear() cannot execute fs.rm yet.
  let releaseBlocker;
  const blocker = cache.enqueue(() => new Promise((resolve) => { releaseBlocker = resolve; }));
  const clearPromise = cache.clear();

  // Even though the file is still on disk behind the blocker, read() must not observe it.
  assert.equal(await cache.read("p1", "main"), undefined);

  releaseBlocker();
  await Promise.all([blocker, clearPromise]);
  assert.equal(await cache.read("p1", "main"), undefined);

  // Subsequent writes and reads work normally once clear() completes.
  await cache.write({
    userId: "u2", projectId: "p1", branchName: "main",
    revId: "r2", revision: 2, fingerprint: FP2, data: '{"fresh":true}',
  });
  const fresh = await cache.read("p1", "main");
  assert.equal(fresh?.userId, "u2");
  assert.equal(fresh?.data, '{"fresh":true}');
});
