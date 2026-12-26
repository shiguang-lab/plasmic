import {
  clearVerifiedCleanRevsCache,
  computeRawRevFingerprint,
  getVerifiedCleanRev,
  omitRevisionData,
  setVerifiedCleanRev,
} from "@/wab/server/routes/project-rev-cache";
import { getProjectRev } from "@/wab/server/routes/projects";
import type { Request, Response } from "express";
import { MigrationExecutor } from "typeorm";
import { mock } from "vitest-mock-extended";

const calls = vi.hoisted(() => ({
  startup: vi.fn(),
  project: vi.fn(),
  branch: vi.fn(),
  revision: vi.fn(),
  permissions: vi.fn(),
  dependencies: vi.fn(),
  migrate: vi.fn(),
  hostless: vi.fn(),
}));

vi.mock("@/wab/server/routes/project-startup", () => ({
  loadProjectStartup: calls.startup,
}));
vi.mock("@/wab/server/db/DbBundleLoader", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/wab/server/db/DbBundleLoader")>()),
  loadDepPackages: calls.dependencies,
}));
vi.mock("@/wab/server/db/BundleMigrator", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/wab/server/db/BundleMigrator")>()),
  getMigratedBundle: calls.migrate,
}));
vi.mock("@/wab/server/routes/util", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/wab/server/routes/util")>()),
  userDbMgr: () => ({
    getProjectById: calls.project,
    getBranchById: calls.branch,
    getLatestProjectRev: calls.revision,
    getPermissionsForProject: calls.permissions,
    getHostlessVersion: calls.hostless,
    tryGetLatestRevisionSynced: async () => undefined,
    getPublicAppAuthConfig: async () => undefined,
    tryGetNormalActorId: () => undefined,
  }),
}));

function makeReq(query: Request["query"] = {}, headers: Request["headers"] = {}) {
  return {
    params: { projectBranchId: "proj-1" },
    query,
    headers,
    noTxMgr: {
      connection: {
        options: {},
        driver: { options: {}, buildTableName: (name: string) => name },
      },
    },
    promLabels: {},
    analytics: { track: vi.fn() },
  } as unknown as Request;
}

describe("project-rev-cache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearVerifiedCleanRevsCache();
    vi.spyOn(MigrationExecutor.prototype, "getExecutedMigrations").mockResolvedValue([]);
    calls.project.mockResolvedValue({ id: "proj-1", name: "Demo", workspace: null });
    calls.permissions.mockResolvedValue([]);
    calls.hostless.mockResolvedValue({ versionCount: 1 });
    calls.revision.mockResolvedValue({ id: "rev-1", revision: 5, data: '{"root":"1"}' });
    calls.migrate.mockResolvedValue({ root: "1", deps: [] });
    calls.dependencies.mockResolvedValue([]);
    calls.startup.mockReturnValue({
      branches: Promise.resolve([]),
      data: Promise.resolve({ projectId: "proj-1", branchName: "main" }),
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it("changes fingerprint whenever any version or payload input changes", () => {
    const base = {
      revId: "r1",
      revision: 1,
      branchId: undefined,
      modelVersion: 10,
      hostlessDataVersion: 2,
      lastBundleVersion: "250-test",
      data: '{"a":1}',
    };
    const fp = computeRawRevFingerprint(base);
    expect(computeRawRevFingerprint({ ...base })).toBe(fp);
    expect(computeRawRevFingerprint({ ...base, revId: "r2" })).not.toBe(fp);
    expect(computeRawRevFingerprint({ ...base, revision: 2 })).not.toBe(fp);
    expect(computeRawRevFingerprint({ ...base, branchId: "b1" })).not.toBe(fp);
    expect(computeRawRevFingerprint({ ...base, modelVersion: 11 })).not.toBe(fp);
    expect(computeRawRevFingerprint({ ...base, hostlessDataVersion: 3 })).not.toBe(fp);
    expect(computeRawRevFingerprint({ ...base, lastBundleVersion: "251-test" })).not.toBe(fp);
    expect(computeRawRevFingerprint({ ...base, autoUpgradeHostless: true })).not.toBe(
      computeRawRevFingerprint({ ...base, autoUpgradeHostless: false }),
    );
    expect(computeRawRevFingerprint({ ...base, data: '{"a":2}' })).not.toBe(fp);
  });

  it("evicts least-recently-used clean entries and strips data cleanly", () => {
    for (let i = 0; i < 200; i++) {
      setVerifiedCleanRev(`k${i}`, { directDeps: [], fingerprint: `fp${i}` });
    }
    // Touch k0 so k1 becomes the least-recently-used entry.
    expect(getVerifiedCleanRev("k0")?.fingerprint).toBe("fp0");
    setVerifiedCleanRev("k200", { directDeps: [], fingerprint: "fp200" });
    expect(getVerifiedCleanRev("k0")?.fingerprint).toBe("fp0");
    expect(getVerifiedCleanRev("k1")).toBeUndefined();
    const stripped = omitRevisionData({ id: "rev-1", revision: 5, data: "huge" });
    expect(stripped).toEqual({ id: "rev-1", revision: 5 });
    expect("data" in stripped).toBe(false);
  });

  it("omits revFingerprint unless client opts in and keeps default payload identical", async () => {
    const res = mock<Response>();
    await getProjectRev(makeReq({ includeStartup: "true", branchName: JSON.stringify("main") }), res);
    const body = res.json.mock.calls[0][0];
    expect(body.rev.data).toBe('{"root":"1"}');
    expect(body).not.toHaveProperty("revFingerprint");
    expect(body).not.toHaveProperty("revCached");
  });

  it("returns revFingerprint on revCache=1 and omits rev.data + skips migration on matching cachedRevFingerprint", async () => {
    const res1 = mock<Response>();
    await getProjectRev(
      makeReq({ includeStartup: "true", branchName: JSON.stringify("main") }, { "x-plasmic-rev-cache": "1" }),
      res1,
    );
    const body1 = res1.json.mock.calls[0][0];
    expect(body1.rev.data).toBe('{"root":"1"}');
    expect(body1.revFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(calls.migrate).toHaveBeenCalledTimes(1);

    const res2 = mock<Response>();
    await getProjectRev(
      makeReq(
        { includeStartup: "true", branchName: JSON.stringify("main") },
        { "x-plasmic-cached-rev": body1.revFingerprint },
      ),
      res2,
    );
    const body2 = res2.json.mock.calls[0][0];
    expect(body2.revCached).toBe(true);
    expect(body2.revFingerprint).toBe(body1.revFingerprint);
    expect(body2.rev.id).toBe("rev-1");
    expect("data" in body2.rev).toBe(false);
    expect(body2.startup.projectData.perms).toEqual([]);
    // Verified clean revision skips getMigratedBundle on repeat read.
    expect(calls.migrate).toHaveBeenCalledTimes(1);
    expect(calls.permissions).toHaveBeenCalledTimes(2);
  });

  it("skips getMigratedBundle on repeat read for projects with dependencies too", async () => {
    calls.migrate.mockResolvedValue({ root: "1", deps: ["dep-1"] });
    calls.dependencies.mockResolvedValue([{ id: "dep-1", model: "{}" }]);

    const res1 = mock<Response>();
    await getProjectRev(makeReq({}, { "x-plasmic-rev-cache": "1" }), res1);
    const body1 = res1.json.mock.calls[0][0];
    expect(body1.depPkgs).toHaveLength(1);
    expect(calls.migrate).toHaveBeenCalledTimes(1);

    const res2 = mock<Response>();
    await getProjectRev(
      makeReq({}, { "x-plasmic-cached-rev": body1.revFingerprint }),
      res2,
    );
    const body2 = res2.json.mock.calls[0][0];
    expect(body2.revCached).toBe(true);
    expect(body2.depPkgs).toHaveLength(1);
    expect(calls.migrate).toHaveBeenCalledTimes(1);
    expect(calls.dependencies).toHaveBeenCalledTimes(2);
  });

  it("falls back to full payload when hostlessDataVersion changes", async () => {
    const res1 = mock<Response>();
    await getProjectRev(makeReq({}, { "x-plasmic-rev-cache": "1" }), res1);
    const fp = res1.json.mock.calls[0][0].revFingerprint;

    calls.hostless.mockResolvedValue({ versionCount: 2 });
    const res2 = mock<Response>();
    await getProjectRev(makeReq({}, { "x-plasmic-cached-rev": fp }), res2);
    const body2 = res2.json.mock.calls[0][0];
    expect(body2.revCached).toBeUndefined();
    expect(body2.rev.data).toBe('{"root":"1"}');
    expect(body2.revFingerprint).not.toBe(fp);
    expect(calls.migrate).toHaveBeenCalledTimes(2);
  });

  it("does not emit revFingerprint or cache when getMigratedBundle mutates revision in-place", async () => {
    calls.migrate.mockImplementation(async (rev: { data: string }) => {
      rev.data = '{"root":"1","migrated":true}';
      return { root: "1", migrated: true, deps: [] };
    });
    const res = mock<Response>();
    await getProjectRev(makeReq({}, { "x-plasmic-rev-cache": "1" }), res);
    const body = res.json.mock.calls[0][0];
    expect(body).not.toHaveProperty("revFingerprint");
    expect(body).not.toHaveProperty("revCached");
  });

  it("bypasses rev cache for dontMigrateProject and presentation-code token requests", async () => {
    const res1 = mock<Response>();
    await getProjectRev(makeReq({ dontMigrateProject: "true" }, { "x-plasmic-rev-cache": "1" }), res1);
    expect(res1.json.mock.calls[0][0]).not.toHaveProperty("revFingerprint");

    const res2 = mock<Response>();
    await getProjectRev(makeReq({}, { "x-plasmic-rev-cache": "1" }), res2);
    expect(res2.json.mock.calls[0][0]).toHaveProperty("revFingerprint");

    const res3 = mock<Response>();
    await getProjectRev(
      makeReq({}, { "x-plasmic-cached-rev": res2.json.mock.calls[0][0].revFingerprint, "x-plasmic-presentation-code": "1" }),
      res3,
    );
    expect(res3.json.mock.calls[0][0].rev.data).toBe('{"root":"1"}');
    expect(res3.json.mock.calls[0][0]).not.toHaveProperty("revCached");
  });
});
