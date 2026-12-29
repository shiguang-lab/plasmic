import { resolveImportedHostlessDeps } from "@/wab/server/db/imported-hostless-deps";
import { addOrUpsertTokens } from "@/wab/commons/StyleToken";
import * as semver from "@/wab/commons/semver";
import { toOpaque } from "@/wab/commons/types";
import { ProjectVersionMeta, VersionResolution } from "@/wab/commons/versions";
import { createBranchFromBase } from "@/wab/server/branch";
import {
  emitTask as emitAiTask,
  lockRun as lockAiRun,
  receipt as recordAiReceipt,
} from "@/wab/server/copilot/ai-store";
import { reevaluateDataSourceExprOpIds } from "@/wab/server/data-sources/data-source-utils";
import {
  getLastBundleVersion,
  getMigratedBundle,
  getMigrationsToExecute,
} from "@/wab/server/db/BundleMigrator";
import {
  loadDepPackages,
  unbundlePkgVersion,
} from "@/wab/server/db/DbBundleLoader";
import { getSerializableConnectionOptions } from "@/wab/server/db/DbCon";
import {
  DbMgr,
  ProjectRevisionError,
  ProofSafeDelete,
  SUPER_USER,
} from "@/wab/server/db/DbMgr";
import {
  BREAKING_SCHEMA_VERSION,
  LEGACY_261_BUNDLE_VERSION,
  LEGACY_261_SCHEMA_HASH,
  WIRE_PROTOCOL_HEADER,
  clientSupportsWireProtocol2,
  preserveFieldsAddedAfter261,
  projectBundleForLegacy261,
} from "@/wab/shared/model/bundle-schema";
import {
  getHostlessDataVersionsHash,
  unbundleSite,
} from "@/wab/server/db/bundle-migration-utils";
import { onProjectDelete } from "@/wab/server/db/op-hooks";
import { upgradeReferencedHostlessDeps } from "@/wab/server/db/upgrade-hostless-utils";
import {
  Branch,
  PkgVersion,
  Project,
  ProjectRevision,
} from "@/wab/server/entities/Entities";
import "@/wab/server/extensions";
import { logger } from "@/wab/server/observability";
import { REAL_PLUME_VERSION } from "@/wab/server/pkg-mgr/plume-pkg-mgr";
import { getUser } from "@/wab/server/routes/util";
import { loadProjectStartup } from "@/wab/server/routes/project-startup";
import {
  computeRawRevFingerprint,
  getVerifiedCleanRev,
  omitRevisionData,
  setVerifiedCleanRev,
} from "@/wab/server/routes/project-rev-cache";
import { aiReceiptSchema } from "@/wab/shared/copilot/ai-chat";
import { SELF_HOSTED } from "@/wab/shared/deployment";

import { getEntitledTeam } from "@/wab/server/freeTrial";
import { checkEtagSkippable } from "@/wab/server/routes/loader";
import { moveBundleAssetsToS3 } from "@/wab/server/routes/moveAssetsToS3";
import {
  checkStripeSubscription,
  maybeTriggerPaywall,
  passPaywall,
} from "@/wab/server/routes/team-plans";
import { mkApiTeam } from "@/wab/server/routes/teams";
import {
  commitTransaction,
  parseMetadata,
  parseQueryParams,
  rollbackTransaction,
  startTransaction,
  superDbMgr,
  userDbMgr,
} from "@/wab/server/routes/util";
import { broadcastProjectsMessage } from "@/wab/server/socket-util";
import { withSpan } from "@/wab/server/util/apm-util";
import {
  BadRequestError,
  BundleTypeError,
  NotFoundError,
  SchemaMismatchError,
  StaleCliError,
  UnknownReferencesError,
} from "@/wab/shared/ApiErrors/errors";
import {
  ApiProject,
  ApiProjectMeta,
  BranchId,
  CloneProjectRequest,
  CreateBranchRequest,
  CreateBranchResponse,
  CreateProjectRequest,
  DataSourceId,
  ListBranchesResponse,
  MainBranchId,
  MayTriggerPaywall,
  NewComponentReq,
  NextPublishVersionRequest,
  PkgVersionId,
  ProjectFullDataResponse,
  ProjectId,
  ProjectRevWithoutDataResponse,
  ProjectsRequest,
  ProjectsResponse,
  PublishProjectRequest,
  PublishProjectResponse,
  ResolveSyncRequest,
  SetSiteInfoReq,
  TryMergeRequest,
  TryMergeResponse,
  UpdateBranchRequest,
  UpdateHostUrlRequest,
  UpdateHostUrlResponse,
  UpdateProjectReq,
  UpdateProjectResponse,
  WorkspaceId,
} from "@/wab/shared/ApiSchema";
import { parseProjectBranchId } from "@/wab/shared/ApiSchemaUtil";
import { accessLevelRank } from "@/wab/shared/EntUtil";
import {
  MinimalRevisionInfo,
  PkgVersionInfoMeta,
} from "@/wab/shared/SharedApi";
import { TplMgr } from "@/wab/shared/TplMgr";
import {
  Bundler,
  checkBundleFields,
  checkExistingReferences,
  checkRefsInBundle,
  getAllXRefs,
  removeUnreachableNodesFromBundle,
} from "@/wab/shared/bundler";
import {
  Bundle,
  OutdatedBundleError,
  getBundle,
  getSerializedBundleSize,
  isExpectedBundleVersion,
  parseBundle,
  pickPartialBundle,
} from "@/wab/shared/bundles";
import { componentToDeepReferenced } from "@/wab/shared/cached-selectors";
import { elementSchemaToTpl } from "@/wab/shared/code-components/code-components";
import { extractUsedIconAssetsForComponents } from "@/wab/shared/codegen/image-assets";
import { exportStyleConfig } from "@/wab/shared/codegen/react-p";
import { ExportOpts } from "@/wab/shared/codegen/types";
import { toClassName } from "@/wab/shared/codegen/util";
import { Dict, mkIdMap } from "@/wab/shared/collections";
import {
  arrayEqIgnoreOrder,
  assert,
  ensure,
  ensureType,
  maybe,
  mkShortId,
  mkUuid,
  strictFind,
  uncheckedCast,
  withoutNils,
} from "@/wab/shared/common";
import {
  ComponentType,
  isPageComponent,
  isPlasmicComponent,
} from "@/wab/shared/core/components";
import { syncGlobalContexts, upgradeProjectDeps } from "@/wab/shared/core/project-deps";
import {
  createSite,
  fixDataTokenProjectRefs,
  getAllOpExprSourceIdsUsedInSite,
  localComponents,
  localIcons,
} from "@/wab/shared/core/sites";
import { DEVFLAGS } from "@/wab/shared/devflags";
import {
  Component,
  ProjectDependency,
  Site,
  ensureKnownProjectDependency,
  ensureKnownSite,
} from "@/wab/shared/model/classes";
import { modelSchemaHash } from "@/wab/shared/model/classes-metas";
import { createTaggedResourceId } from "@/wab/shared/perms";
import { requiredPackageVersions } from "@/wab/shared/required-versions";
import { assertSiteInvariants } from "@/wab/shared/site-invariants";
import { mergeUiConfigs } from "@/wab/shared/ui-config-utils";
import { getCodegenUrl } from "@/wab/shared/urls";
import * as Sentry from "@sentry/node";
import type { Request, Response } from "express-serve-static-core";
import {
  fromPairs,
  isString,
  last,
  map,
  omit,
  pick,
  sortBy,
  uniq,
} from "lodash";
import fetch from "node-fetch";
import * as Prettier from "prettier";
import type { SetRequired } from "type-fest";
import { EntityManager, MigrationExecutor } from "typeorm";

export function mkApiProject(project: Project): ApiProject {
  const team = project.workspace?.team
    ? mkApiTeam(project.workspace.team)
    : null;
  return {
    ...omit(project, "workspace", "secretApiToken"),
    workspaceName: project.workspace?.name || null,
    parentTeamId: team?.parentTeamId || null,
    teamId: project.workspace?.teamId || null,
    teamName: team?.name || null,
    featureTier: team?.featureTier || null,
    uiConfig: mergeUiConfigs(
      team?.uiConfig,
      project.workspace?.uiConfig,
      project.uiConfig,
    ),
    contentCreatorConfig:
      SELF_HOSTED ||
      project.workspace?.team?.featureTier?.editContentCreatorMode
        ? project.workspace?.contentCreatorConfig
        : null,
    isUserStarter: project.isUserStarter ?? false,
  };
}

/**
 * Extracts consistent revision metadata for broadcasting project updates.
 * This ensures all broadcast messages contain the same revision fields.
 */
export function mkRevisionBroadcastData(
  rev: ProjectRevision,
): MinimalRevisionInfo {
  return {
    createdAt: rev.createdAt,
    createdById: rev.createdById,
    id: rev.id,
    branchId: rev.branchId,
    revision: rev.revision,
  };
}

export async function getProjectsData(req: Request, data: ProjectsRequest): Promise<ProjectsResponse> {
  const mgr = userDbMgr(req);


  const projects =
    data.query === "byIds"
      ? await mgr.getProjectsById(data.projectIds)
      : data.query === "byWorkspace"
        ? await mgr.getProjectsByWorkspaces([data.workspaceId])
        : await mgr.listProjectsForSelf();

  const privateProjsIds = projects
    .filter((project) => !project.readableByPublic)
    .map((project) => project.id);
  const publicProjsIds = projects
    .filter((project) => project.readableByPublic)
    .map((project) => project.id);
  const perms = (await mgr.getPermissionsForProjects(privateProjsIds)).concat(
    (await mgr.getPermissionsForProjects(publicProjsIds)).filter((perm) => {
      return accessLevelRank(perm.accessLevel) >= accessLevelRank("commenter");
    }),
  );

  return {
      projects: projects.map((p) => mkApiProject(p)),
      perms,
  };
}

export async function listProjects(req: Request, res: Response) {
  res.json(await getProjectsData(req, parseQueryParams(req) as ProjectsRequest));
}

export async function createProject(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const { bundler } = req;

  const { name, workspaceId, isPublic }: CreateProjectRequest = req.body;

  const site = createSite();

  const { project, rev } = await mgr.createProjectAndSaveRev({
    site,
    bundler,
    name: name ?? "Untitled Project",
    workspaceId,
    isPublic,
  });
  req.analytics.track("Create project", {
    projectId: project.id,
  });
  req.promLabels.projectId = project.id;
  res.json({ project: mkApiProject(project), rev: omit(rev, "data") });
}

export async function createProjectWithHostlessPackages(
  req: Request,
  res: Response,
) {
  const mgr = userDbMgr(req);
  const { bundler } = req;

  const site = createSite();
  const { hostLessPackagesInfo, name } = req.body;
  const hostLessProjectIds: string[] = [];
  for (const hostLessPackageInfo of hostLessPackagesInfo) {
    const projectDependency = await mgr.createHostLessProject(
      hostLessPackageInfo,
      bundler,
    );
    site.projectDependencies.push(projectDependency);
    hostLessProjectIds.push(projectDependency.projectId);

    syncGlobalContexts(projectDependency, site);
  }

  const { project, rev } = await mgr.createProjectAndSaveRev({
    site,
    bundler,
    name: name ?? "Untitled Project",
  });

  req.promLabels.projectId = project.id;
  res.json({
    project: mkApiProject(project),
    rev: omit(rev, "data"),
    // Allows a test to add `hostLessComponents` devflags for packages not yet installed
    hostLessProjectIds,
  });
}

export async function cloneProject(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const { projectId } = req.params;
  const { name, workspaceId, branchName }: CloneProjectRequest = req.body;
  const project = await mgr.cloneProject(projectId as ProjectId, req.bundler, {
    name,
    workspaceId,
    branchName,
    ownerEmail: req.user?.email,
  });
  req.promLabels.projectId = projectId;
  res.json({ projectId: project.id, workspaceId: project.workspaceId });
}

export async function clonePublishedTemplate(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const { projectId } = req.params;
  const pkg = await mgr.getPkgByProjectId(projectId);
  if (!pkg) {
    throw new NotFoundError(`Unknown template project id ${projectId}`);
  }
  const { name, workspaceId, hostUrl, version }: CloneProjectRequest = req.body;
  const project = await mgr.clonePublishedTemplate(projectId, req.bundler, {
    name,
    workspaceId,
    hostUrl,
    ownerEmail: req.user?.email,
    version,
  });
  req.analytics.track("Clone template", {
    projectId: project.id,
    projectName: project.name,
  });
  req.promLabels.projectId = projectId;
  res.json({ projectId: project.id, token: project.projectApiToken });
}

type DataSourceReplacement = {
  fakeSourceId: string;
};

export async function importProject(req: Request, res: Response) {
  let {
    name,
    data,
    publish,
    prefilled,
    keepProjectIdsAndNames,
    updateImportedHostLess,
    dataSourceReplacement,
    migrationsStrict,
    projectDomains,
    workspaceId,
  } = req.body as {
    data: string;
    name?: string;
    publish?: boolean;
    prefilled?: boolean;
    keepProjectIdsAndNames?: boolean; // keepProjectIdsAndNames shouldn't be used together with publish
    migrationsStrict?: boolean; // Used for tests only
    updateImportedHostLess?: boolean;
    dataSourceReplacement?: DataSourceReplacement;
    projectDomains?: string[];
    workspaceId?: WorkspaceId;
  };

  const isSystemAdmin =
    process.env.NODE_ENV !== "production" ||
    !!(req as any).shiguangIdentity?.roles?.includes("system-admin");

  if (!isSystemAdmin) {
    keepProjectIdsAndNames = false;
    dataSourceReplacement = undefined;
    projectDomains = undefined;
    publish = false;
    prefilled = false;
  }

  let parsed: any;
  try {
    parsed = typeof data === "string" ? JSON.parse(data) : data;
  } catch (err) {
    throw new BadRequestError("Invalid JSON in project data");
  }

  if (
    parsed &&
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    parsed.format === "plasmic/project" &&
    Array.isArray(parsed.bundles)
  ) {
    if (typeof parsed.name === "string" && parsed.name.trim()) {
      name = parsed.name.trim();
    }
    parsed = parsed.bundles;
  }

  const bundles = parsed as [string, Bundle][] | ProjectFullDataResponse;
  const mgr = userDbMgr(req);

  if (!Array.isArray(bundles)) {
    if (!bundles || typeof bundles !== "object" || !("project" in bundles)) {
      throw new BadRequestError(
        "Invalid project file: expected a valid .plasmic project",
      );
    }
    const project = await importFullProjectData(bundles, mgr, req.bundler, {
      name,
      workspaceId,
    });
    res.json({
      projectId: project.id,
      projectApiToken: project.projectApiToken,
      workspaceId: project.workspaceId,
    });
    return;
  }

  if (!bundles.length) {
    throw new BadRequestError(
      "Invalid project file: project data bundles are empty",
    );
  }

  const bundler = req.bundler;

  const project = await doImportProject(bundles, mgr, bundler, {
    projectName: name,
    keepProjectIdsAndNames,
    dataSourceReplacement,
    migrationsStrict,
    workspaceId,
  });
  req.promLabels.projectId = project.id;

  if (name) {
    await mgr.updateProject({ id: project.id, name });
  }

  if (updateImportedHostLess) {
    await upgradeReferencedHostlessDeps(mgr, project.id);
  }

  if (projectDomains && projectDomains.length > 0) {
    await mgr.setDomainsForProject(projectDomains, project.id);
  }

  if (publish) {
    const { pkgVersion } = await mgr.publishProject(
      project.id,
      "1.0.0",
      [],
      "",
    );
    if (prefilled) {
      await mgr.updatePkgVersion(
        pkgVersion.pkgId,
        pkgVersion.version,
        pkgVersion.branchId,
        {
          isPrefilled: true,
        },
      );
    }
  }

  res.json({
    projectId: project.id,
    projectApiToken: project.projectApiToken,
    workspaceId: project.workspaceId,
  });
}

export async function doImportProject(
  bundles: [string, Bundle][],
  mgr: DbMgr,
  bundler: Bundler,
  opts?: {
    keepProjectIdsAndNames?: boolean;
    projectName?: string;
    migrationsStrict?: boolean;
    dataSourceReplacement?: DataSourceReplacement;
    workspaceId?: WorkspaceId;
  },
): Promise<Project> {
  const depBundles = bundles.slice(0, bundles.length - 1);
  const [oldProjectId, siteBundle] = ensure(
    last(bundles),
    "Couldn't find last bundle",
  );
  const oldToNewUuid = new Map<string, string>();
  const newPkgVersionById = new Map<string, { id: string; model: string }>();
  const oldToNewProjectId = new Map<ProjectId, ProjectId>();

  const managedDeps = opts?.keepProjectIdsAndNames
    ? new Map<string, ProjectDependency>()
    : await resolveImportedHostlessDeps(depBundles, mgr, bundler);
  const replacements: { oldDep: ProjectDependency; newDep: ProjectDependency }[] = [];
  const upgradeImportedDeps = (site: Site) => {
    upgradeProjectDeps(site, replacements.filter(({ oldDep }) => site.projectDependencies.includes(oldDep)));
  };

  const migrateBundle = async (bundle: Bundle) => {
    const migrations = await getMigrationsToExecute(bundle.version);
    for (const migration of migrations) {
      const entity = { id: "id" } as PkgVersion | ProjectRevision;
      const db = {
        getPkgVersionById: (id: string) => {
          const res = newPkgVersionById.get(id);
          if (!res) {
            throw new Error("Unknown id " + id);
          }
          return {
            id,
            model: res.model,
          };
        },
        tryGetDevFlagOverrides: () => undefined,
        // Allowed during import only after saving the bundle
        allowProjectToDataSources: () => undefined,
      } as any;
      await migration.migrate(bundle, db, entity);
      bundle.version = migration.name;
      if (opts?.migrationsStrict) {
        if (migration.name.includes("migrate-hostless")) {
          // Make sure the migrate hostless will try to unbundle the project
          // (otherwise they might just skip the bundle since there's no
          // dependency on hostless projects)
          const tmpBundler = new Bundler();
          const { siteOrProjectDep } = await unbundleSite(
            tmpBundler,
            bundle,
            db,
            entity,
          );
          tmpBundler.bundle(
            siteOrProjectDep,
            entity.id,
            bundle.version || "0-new-version",
          );
        }
      }
    }
    if (opts?.migrationsStrict && DEVFLAGS.autoUpgradeHostless) {
      // Ditto
      const entity = { id: "id" } as PkgVersion | ProjectRevision;
      const db = {
        getPkgVersionById: (id: string) => {
          const res = newPkgVersionById.get(id);
          if (!res) {
            throw new Error("Unknown id " + id);
          }
          return {
            id,
            model: res.model,
          };
        },
        tryGetDevFlagOverrides: () => undefined,
        // Allowed during import only after saving the bundle
        allowProjectToDataSources: () => undefined,
      } as any;
      const tmpBundler = new Bundler();
      const { siteOrProjectDep } = await unbundleSite(
        tmpBundler,
        bundle,
        db,
        entity,
      );
      tmpBundler.bundle(
        siteOrProjectDep,
        entity.id,
        bundle.version || "0-new-version",
      );
    }
    bundle.version = await getLastBundleVersion();
  };

  const fixXrefs = (bundle: Bundle) => {
    // Fix refs to the other deps
    const xrefs = getAllXRefs(bundle);
    xrefs.forEach((xref) => {
      xref.__xref.uuid = ensure(
        oldToNewUuid.get(xref.__xref.uuid),
        () =>
          `Xref to missing dep ${
            xref.__xref.uuid
          }, only know of ${JSON.stringify([...oldToNewUuid.keys()])}`,
      );
    });

    bundle.deps = bundle.deps.map((s) =>
      ensure(
        oldToNewUuid.get(s),
        () =>
          `Missing dep ${s}, only know of ${JSON.stringify([
            ...oldToNewUuid.keys(),
          ])}`,
      ),
    );
  };

  // Extract project IDs from all bundles and create projects to build
  // the complete oldToNewProjectId mapping before fixing data token refs.
  if (!opts?.keepProjectIdsAndNames) {
    for (const [i, [id, dep]] of depBundles.entries()) {
      if (managedDeps.has(id)) { continue; }
      // Extract projectId directly from the bundle structure to avoid unbundling
      const rootObj = dep.map[dep.root];
      if (rootObj.__type !== "ProjectDependency") {
        throw new Error(`Expected ProjectDependency, got ${rootObj.__type}`);
      }
      const oldDepProjectId = rootObj.projectId as ProjectId;

      let newProjectId = oldToNewProjectId.get(oldDepProjectId);
      if (!newProjectId) {
        const { project } = await mgr.createProject({
          name: `Imported Dep${depBundles.length > 1 ? ` ${i + 1}` : ""}`,
          workspaceId: opts?.workspaceId,
        });
        newProjectId = project.id;
      }
      oldToNewProjectId.set(oldDepProjectId, newProjectId);
    }

    // Add main project mapping
    const { project: mainProject } = await mgr.createProject({
      name: opts?.projectName || `Imported Project`,
      workspaceId: opts?.workspaceId,
    });
    oldToNewProjectId.set(oldProjectId as ProjectId, mainProject.id);
  }

  // Process dependencies with complete project ID mapping
  for (const [i, [id, dep]] of depBundles.entries()) {
    fixXrefs(dep);

    const tmpUuid = mkUuid();
    await migrateBundle(dep);
    const projectDep = ensureKnownProjectDependency(
      bundler.unbundle(dep, tmpUuid),
    );

    upgradeImportedDeps(projectDep.site);
    const managedDep = managedDeps.get(id);
    if (managedDep) {
      replacements.push({ oldDep: projectDep, newDep: managedDep });
      oldToNewUuid.set(id, tmpUuid);
      newPkgVersionById.set(tmpUuid, { id: tmpUuid, model: JSON.stringify(dep) });
      continue;
    }

    // Store the old project ID before it gets changed
    const oldDepProjectId = projectDep.projectId as ProjectId;

    let pkgVersion: PkgVersion;
    let newBundle: Bundle;

    // If we are going to keep the project ids and names, we will keep the versions as well
    const pkgVersionToUse = opts?.keepProjectIdsAndNames
      ? projectDep.version
      : "0.0.1";

    const projectDepExists = await mgr.checkIfProjectIdExists(
      projectDep.projectId,
    );

    const currentPkg = projectDepExists
      ? await mgr.getPkgByProjectId(projectDep.projectId)
      : undefined;

    if (
      !currentPkg ||
      !(await mgr.tryGetPkgVersion(currentPkg.id, pkgVersionToUse)) ||
      !opts?.keepProjectIdsAndNames
    ) {
      async function getOrCreateProject() {
        if (projectDepExists && opts?.keepProjectIdsAndNames) {
          return mgr.getProjectById(projectDep.projectId);
        } else if (
          !opts?.keepProjectIdsAndNames &&
          oldToNewProjectId.has(oldDepProjectId)
        ) {
          // Use the project created in the first pass
          return mgr.getProjectById(oldToNewProjectId.get(oldDepProjectId)!);
        } else {
          const { project } = await mgr.createProject({
            name: !opts?.keepProjectIdsAndNames
              ? `Imported Dep${depBundles.length > 1 ? ` ${i + 1}` : ""}`
              : projectDep.name,
            projectId: opts?.keepProjectIdsAndNames
              ? projectDep.projectId
              : undefined,
            workspaceId: opts?.workspaceId,
          });
          return project;
        }
      }

      const project = await getOrCreateProject();
      const pkg = await mgr.createPkgByProjectId(project.id);

      projectDep.pkgId = pkg.id;
      projectDep.projectId = project.id;
      projectDep.version = pkgVersionToUse;

      // Fix data token references for all project ID mappings
      if (!opts?.keepProjectIdsAndNames) {
        oldToNewProjectId.forEach((newDepId, oldDepId) => {
          fixDataTokenProjectRefs(projectDep.site, oldDepId, newDepId);
        });
      }

      const depSite = bundler.bundle(projectDep.site, tmpUuid, dep.version);
      newBundle = bundler.bundle(projectDep, tmpUuid, dep.version);

      async function getNextRevisionNum() {
        try {
          const lastRev = await mgr.getLatestProjectRev(project.id);
          return lastRev.revision + 1;
        } catch (err) {
          const rev = await mgr.createFirstProjectRev(project.id);
          return rev.revision + 1;
        }
      }

      const rev = await mgr.saveProjectRev({
        projectId: project.id,
        data: JSON.stringify(depSite),
        revisionNum: await getNextRevisionNum(),
      });

      pkgVersion = await mgr.insertPkgVersion(
        pkg.id,
        pkgVersionToUse,
        JSON.stringify(newBundle),
        [],
        "",
        rev.revision,
      );
    } else {
      newBundle = bundler.bundle(projectDep, tmpUuid, dep.version);
      assert(currentPkg, "Pkg not found");
      pkgVersion = await mgr.getPkgVersion(currentPkg.id, pkgVersionToUse);
    }

    newPkgVersionById.set(pkgVersion.id, pkgVersion);
    // unbundle with the correct uuid
    ensureKnownProjectDependency(bundler.unbundle(newBundle, pkgVersion.id));
    oldToNewUuid.set(id, pkgVersion.id);
  }

  fixXrefs(siteBundle);
  await migrateBundle(siteBundle);

  let project: Project;
  let rev: ProjectRevision;
  const newProjectId = oldToNewProjectId.get(oldProjectId as ProjectId);

  if (!opts?.keepProjectIdsAndNames && newProjectId) {
    // Use the newly created project
    project = await mgr.getProjectById(newProjectId);
    rev = await mgr.getLatestProjectRev(project.id);
  } else {
    const result = await mgr.createProject({
      name:
        opts?.keepProjectIdsAndNames && opts?.projectName
          ? opts.projectName
          : (opts?.projectName || `Imported Project`),
      projectId: opts?.keepProjectIdsAndNames ? oldProjectId : undefined,
      workspaceId: opts?.workspaceId,
    });
    project = result.project;
    rev = result.rev;
  }

  // Ensure we can unbundle the site
  const unbundledSite = ensureKnownSite(
    bundler.unbundle(siteBundle, project.id),
  );

  upgradeImportedDeps(unbundledSite);

  // Update data token references for ALL project ID mappings
  if (!opts?.keepProjectIdsAndNames) {
    oldToNewProjectId.forEach((newDepId, oldDepId) => {
      fixDataTokenProjectRefs(unbundledSite, oldDepId, newDepId);
    });
    // Re-bundle with the fixed data token references
    const newBundle = bundler.bundle(
      unbundledSite,
      project.id,
      siteBundle.version,
    );
    Object.assign(siteBundle, newBundle);
  }

  if (unbundledSite.hostLessPackageInfo) {
    const devflagsStr = (await mgr.tryGetDevFlagOverrides())?.data;
    if (devflagsStr) {
      const devflags = JSON.parse(devflagsStr);
      const { hostLessWorkspaceId } = devflags;
      await mgr.updateProject({
        id: project.id,
        workspaceId: hostLessWorkspaceId,
      });
    }
  }

  if (opts?.dataSourceReplacement) {
    const sourceIds = getAllOpExprSourceIdsUsedInSite(unbundledSite);
    const { fakeSourceId } = opts.dataSourceReplacement;
    const oldToNewSourceIds = fromPairs(
      sourceIds.map((id) => [id, fakeSourceId]),
    );
    await reevaluateDataSourceExprOpIds(mgr, unbundledSite, oldToNewSourceIds);
    const newBundle = bundler.bundle(
      unbundledSite,
      project.id,
      siteBundle.version,
    );
    Object.assign(siteBundle, newBundle);
  }

  const sourceIds = getAllOpExprSourceIdsUsedInSite(unbundledSite);
  // We try to allow, but if it fails, we ignore it, since this is to insert
  // a bundle we don't known if it's valid or not
  try {
    await mgr.allowProjectToDataSources(
      project.id,
      sourceIds as DataSourceId[],
    );
  } catch (err) {
    logger().error(
      `Failed to allow project ${project.id} to data sources ${sourceIds.join(
        ",",
      )}`,
      err,
    );
  }

  const latestRev = await mgr.saveProjectRev({
    projectId: project.id,
    data: JSON.stringify(siteBundle),
    revisionNum: rev.revision + 1,
  });

  if (opts?.keepProjectIdsAndNames) {
    const pkg = await mgr.createPkgByProjectId(project.id);

    const dep = new ProjectDependency({
      uuid: mkShortId(),
      pkgId: pkg.id,
      projectId: project.id,
      version: "0.0.1",
      name: pkg.name,
      site: unbundledSite,
    });

    const depBundle = bundler.bundle(
      dep,
      project.id,
      await getLastBundleVersion(),
    );

    const pkgVersion = await mgr.insertPkgVersion(
      pkg.id,
      "0.0.1",
      JSON.stringify(depBundle),
      [],
      "",
      latestRev.revision,
    );

    ensureKnownProjectDependency(bundler.unbundle(depBundle, pkgVersion.id));
  }

  return project;
}

async function importFullProjectData(
  data: ProjectFullDataResponse,
  mgr: DbMgr,
  bundler: Bundler,
  opts?: {
    name?: string;
    workspaceId?: WorkspaceId;
  },
) {
  const { branches, pkgVersions, project: projectData, revisions } = data;
  const { project: newProject } = await mgr.createProject({
    name: opts?.name || `Imported Project (${projectData.name})`,
    workspaceId: opts?.workspaceId,
  });
  const newPkg = await mgr.createPkgByProjectId(newProject.id);
  const oldToNewPkgVersionId = new Map<string, string>();
  const newPkgVersionById = new Map<string, PkgVersion>();
  const oldToNewProjectId = new Map<ProjectId, ProjectId>([
    [projectData.id, newProject.id],
  ]);
  const oldProjectIdToNewPkgId = new Map<ProjectId, string>([
    [projectData.id, newPkg.id],
  ]);

  const migrateBundle = async (bundle: Bundle) => {
    const migrations = await getMigrationsToExecute(bundle.version);
    for (const migration of migrations) {
      await migration.migrate(
        bundle,
        {
          getPkgVersionById: (id: string) => {
            const res = newPkgVersionById.get(id);
            if (!res) {
              throw new Error("Unknown id " + id);
            }
            return {
              id,
              model: res.model,
            };
          },
          tryGetDevFlagOverrides: () => undefined,
        } as any,
        { id: "id" } as PkgVersion | ProjectRevision,
      );
      bundle.version = migration.name;
    }
    bundle.version = await getLastBundleVersion();
  };

  const fixXrefs = (bundle: Bundle) => {
    // Fix refs to the other deps
    const xrefs = getAllXRefs(bundle);
    xrefs.forEach((xref) => {
      xref.__xref.uuid = ensure(
        oldToNewPkgVersionId.get(xref.__xref.uuid),
        () =>
          `Xref to missing dep ${
            xref.__xref.uuid
          }, only know of ${JSON.stringify([...oldToNewPkgVersionId.keys()])}`,
      );
    });

    bundle.deps = bundle.deps.map((s) =>
      ensure(
        oldToNewPkgVersionId.get(s),
        () =>
          `Missing dep ${s}, only know of ${JSON.stringify([
            ...oldToNewPkgVersionId.keys(),
          ])}`,
      ),
    );
  };

  let tmpBranch: Branch | undefined = undefined;
  let tmpBranchVersion = 1;

  if (pkgVersions[0] && pkgVersions[0].branchId !== MainBranchId) {
    // The ancestor pkg version must be in main branch
    pkgVersions[0].branchId = MainBranchId;
    pkgVersions[0].version = "0.0.0"; // Avoid duplicate versions / ancestor with higher version
  }

  // Create projects for all unique dependency project IDs
  // so the complete oldToNewProjectId mapping is available before fixing data token refs
  const uniqueDepProjectIds = new Set(pkgVersions.map((pkg) => pkg.projectId));
  let depIndex = 1;
  for (const depProjectId of uniqueDepProjectIds) {
    if (!oldToNewProjectId.has(depProjectId)) {
      const { project } = await mgr.createProject({
        name: `Imported Dep${
          uniqueDepProjectIds.size > 1 ? ` ${depIndex++}` : ""
        }`,
      });
      oldToNewProjectId.set(depProjectId, project.id);
      const pkg = await mgr.createPkgByProjectId(project.id);
      oldProjectIdToNewPkgId.set(depProjectId, pkg.id);
    }
  }

  // Store dependencies and published versions
  for (const [
    i,
    { data: dep, id: oldId, projectId: depProjectId, version, branchId },
  ] of pkgVersions.entries()) {
    fixXrefs(dep);
    const tmpUuid = mkUuid();
    await migrateBundle(dep);
    const projectDep = ensureKnownProjectDependency(
      bundler.unbundle(dep, tmpUuid),
    );

    const newProjectId = ensure(
      oldToNewProjectId.get(depProjectId),
      () => `Missing new project ID for ${depProjectId}`,
    );
    const newPkgId = ensure(
      oldProjectIdToNewPkgId.get(depProjectId),
      () => `Missing new pkg ID for ${depProjectId}`,
    );

    // Fix data token references to use the new project IDs for all pkgVersions
    logger().error(`FIXING ${[...oldToNewProjectId].length}`);
    oldToNewProjectId.forEach((newDepId, oldDepId) => {
      logger().error(`FIXING ${oldDepId}, ${newDepId}`);
      fixDataTokenProjectRefs(projectDep.site, oldDepId, newDepId);
    });

    const latestRev = await mgr.getLatestProjectRevNumber(newProjectId);

    projectDep.pkgId = newPkgId;
    projectDep.projectId = newProjectId;
    projectDep.version = version;

    const depSite = bundler.bundle(projectDep.site, tmpUuid, dep.version);
    const newBundle = bundler.bundle(projectDep, tmpUuid, dep.version);

    const rev = await mgr.saveProjectRev({
      projectId: newProjectId,
      data: JSON.stringify(depSite),
      revisionNum: latestRev + 1,
    });

    if (branchId !== MainBranchId) {
      // We shouldn't save PkgVersions from other branches into main
      if (!tmpBranch) {
        const prevPkgVersion = oldToNewPkgVersionId.get(pkgVersions[i - 1].id);
        tmpBranch = await mgr.createBranch(newProject.id, {
          name: "tmp-branch-" + mkShortId(),
          pkgVersion: ensure(
            newPkgVersionById.get(prevPkgVersion!),
            () => `Failed to get PkgVersion by id ${prevPkgVersion}`,
          ),
        });
      }
    }

    const pkgVersion = await mgr.insertPkgVersion(
      newPkgId,
      branchId !== MainBranchId ? `0.0.${tmpBranchVersion++}` : version,
      JSON.stringify(newBundle),
      [],
      "",
      rev.revision,
      branchId !== MainBranchId ? tmpBranch!.id : undefined,
    );

    // unbundle with the correct uuid
    ensureKnownProjectDependency(bundler.unbundle(newBundle, pkgVersion.id));
    oldToNewPkgVersionId.set(oldId, pkgVersion.id);
    newPkgVersionById.set(pkgVersion.id, pkgVersion);
  }

  const oldToNewBranchId = new Map<BranchId, BranchId>();

  // Store latest branch revisions
  for (const branchData of [...branches, { id: MainBranchId, name: "main" }]) {
    const oldPkgVersionId = projectData.commitGraph.branches[branchData.id];
    const newPkgVersionId = ensure(
      oldToNewPkgVersionId.get(oldPkgVersionId),
      () => `Failed to get new uuid for PkgVersion ${oldPkgVersionId}`,
    );
    let newBranchId: BranchId | undefined = undefined;
    const branchRevisionData = ensure(
      revisions.find(({ branchId }) => branchId === branchData.id),
      () =>
        `Couldn't find revision for branch ${branchData.name} (${branchData.id})`,
    );

    if (branchData.id !== MainBranchId) {
      const newBranch = await mgr.createBranch(newProject.id, {
        name: branchData.name,
        pkgVersion: ensure(
          newPkgVersionById.get(newPkgVersionId),
          () => `Failed to get PkgVersion by id ${newPkgVersionId}`,
        ),
      });
      newBranchId = newBranch.id;
      oldToNewBranchId.set(branchData.id as BranchId, newBranchId);
    }

    const revBundle = branchRevisionData.data;
    fixXrefs(revBundle);
    // Ensure we can unbundle the site
    await migrateBundle(revBundle);
    const tmpUuid = mkUuid();
    const revSite = ensureKnownSite(bundler.unbundle(revBundle, tmpUuid));

    // Fix data token references to use the new project IDs
    // Pass the full mapping so references to dependencies are also fixed
    oldToNewProjectId.forEach((newId, oldId) => {
      fixDataTokenProjectRefs(revSite, oldId, newId);
    });
    // Re-bundle with the fixed data token references
    const fixedRevBundle = bundler.bundle(revSite, tmpUuid, revBundle.version);
    Object.assign(revBundle, fixedRevBundle);

    await mgr.saveProjectRev({
      projectId: newProject.id,
      data: JSON.stringify(revBundle),
      revisionNum:
        (await mgr.getLatestProjectRevNumber(
          newProject.id,
          branchData.id !== MainBranchId
            ? { branchId: newBranchId }
            : undefined,
        )) + 1,
      ...(branchData.id !== MainBranchId ? { branchId: newBranchId } : {}),
    });
  }

  // Update commit graph
  // We don't send all commits as it would be too much data, so we only send
  // the pkgVersions for each branch and each pair of lowest common ancestor
  // they have (which are the only reachable pkgVersions by the merge algorithm)
  // so we need to fill fake values for the other PkgVersions
  for (const oldPkgVersionId of Object.keys(projectData.commitGraph.parents)) {
    if (oldToNewPkgVersionId.has(oldPkgVersionId)) {
      continue;
    }
    if (!tmpBranch) {
      const prevPkgVersion = oldToNewPkgVersionId.get(last(pkgVersions)!.id);
      tmpBranch = await mgr.createBranch(newProject.id, {
        name: "tmp-branch-" + mkShortId(),
        pkgVersion: ensure(
          newPkgVersionById.get(prevPkgVersion!),
          () => `Failed to get PkgVersion by id ${prevPkgVersion}`,
        ),
      });
    }
    const pkgVersion = await mgr.insertPkgVersion(
      newPkg.id,
      `0.0.${tmpBranchVersion++}`,
      "{}",
      [],
      "",
      1,
      tmpBranch!.id,
    );
    oldToNewPkgVersionId.set(oldPkgVersionId, pkgVersion.id);
  }
  if (tmpBranch) {
    await mgr.deleteBranch(tmpBranch.id);
  }
  await mgr.updateCommitGraphForProject(newProject.id, (graph) => {
    graph.branches = Object.fromEntries(
      withoutNils(
        Object.entries(projectData.commitGraph.branches).map(
          ([oldBranchId, oldPkgVersionId]) =>
            oldBranchId === MainBranchId ||
            oldToNewBranchId.has(oldBranchId as BranchId)
              ? [
                  oldBranchId === MainBranchId
                    ? oldBranchId
                    : ensure(
                        oldToNewBranchId.get(oldBranchId as BranchId),
                        () => `Couldn't find new branch for ${oldBranchId}`,
                      ),
                  ensure(
                    oldToNewPkgVersionId.get(oldPkgVersionId),
                    () =>
                      `Couldn't find new pkgVersionId for ${oldPkgVersionId}`,
                  ) as PkgVersionId,
                ]
              : undefined,
        ),
      ),
    );
    graph.parents = Object.fromEntries(
      Object.entries(projectData.commitGraph.parents).map(
        ([oldChildrenId, oldParentIds]) => [
          ensure(
            oldToNewPkgVersionId.get(oldChildrenId),
            () => `Couldn't find new pkgVersionId for ${oldChildrenId}`,
          ),
          oldParentIds.map((oldParentId) =>
            ensure(
              oldToNewPkgVersionId.get(oldParentId),
              () => `Couldn't find new pkgVersionId for ${oldParentId}`,
            ),
          ),
        ],
      ),
    );
  });

  return newProject;
}

export async function getModelUpdates(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const projectId = req.params.projectId;
  req.promLabels.projectId = projectId;
  const {
    revisionNum,
    installedDeps: installedDepsArray,
    branchId,
  } = parseQueryParams(req);
  const installedDeps = new Set<string>(installedDepsArray);
  const getDeps = async (bundle: Bundle) => {
    if (bundle.deps.every((dep) => installedDeps.has(dep))) {
      return [];
    }
    return loadDepPackages(mgr, bundle);
  };

  const partialChanges = sortBy(
    await mgr.getPartialRevsFromRevisionNumber(
      projectId,
      revisionNum,
      branchId,
    ),
    (p) => p.revision,
  );
  const latestVersion = await getLastBundleVersion();
  if (
    partialChanges.length === 0 ||
    partialChanges[0].revision !== revisionNum + 1
  ) {
    const rev = await mgr.getLatestProjectRev(projectId, {
      branchId,
      revisionNumOnly: true,
    });
    if (rev.revision === revisionNum) {
      // Up to date - no data to fetch
      res.json({ data: null });
    } else {
      // We don't have the incremental changes starting from that revision in
      // cache, so the project will need to reload the entire revision
      res.json({
        needsReload: true,
      });
    }
  } else {
    // Merge partial changes since that revision
    const { data, deletedIids, modifiedComponentIids } =
      mergePartialChangesBundles(partialChanges, latestVersion);
    const deps = await getDeps(data);

    res.json({
      data: clientSupportsWireProtocol2(req.headers[WIRE_PROTOCOL_HEADER])
        ? JSON.stringify(data)
        : projectBundleForLegacy261(JSON.stringify(data)),
      revision: ensure(last(partialChanges), "Couldn't find last partialChange")
        .revision,
      depPkgs: deps
        .filter((dep) => !installedDeps.has(dep.id))
        .map((dep) =>
          clientSupportsWireProtocol2(req.headers[WIRE_PROTOCOL_HEADER]) ||
          typeof (dep as any).model !== "string"
            ? dep
            : { ...dep, model: projectBundleForLegacy261((dep as any).model) },
        ),
      deletedIids,
      modifiedComponentIids,
    });
  }
}

/**
 * Merge sequential partial revision bundles into a single response bundle without
 * copying the accumulated map on every revision or mutating cached input objects.
 */
export function mergePartialChangesBundles(
  partialChanges: Array<{
    data: string | null;
    deletedIids: string;
    modifiedComponentIids?: string[] | null;
  }>,
  latestVersion: string,
) {
  const firstBundle = getBundle(partialChanges[0] as any, latestVersion);
  const deletedIids = new Set(
    JSON.parse(partialChanges[0].deletedIids) as string[],
  );
  const modifiedComponentIids = new Set(
    partialChanges[0].modifiedComponentIids ?? [],
  );
  if (partialChanges.length === 1) {
    return {
      data: firstBundle,
      deletedIids: Array.from(deletedIids),
      modifiedComponentIids: Array.from(modifiedComponentIids),
    };
  }
  let lastBundle = firstBundle;
  const mergedMap: Record<string, any> = { ...firstBundle.map };
  for (const change of partialChanges.slice(1)) {
    const changeBundle = getBundle(change as any, latestVersion);
    lastBundle = changeBundle;
    const newDeletedIids = JSON.parse(change.deletedIids) as string[];
    Object.keys(changeBundle.map).forEach((iid) => deletedIids.delete(iid));
    newDeletedIids.forEach((iid) => deletedIids.add(iid));
    change.modifiedComponentIids?.forEach((c) =>
      modifiedComponentIids.add(c),
    );
    Object.entries(changeBundle.map).forEach(([iid, json]) => {
      if (mergedMap[iid]) {
        assert(
          mergedMap[iid].__type === json.__type,
          `newMap[${iid}] has type ${mergedMap[iid].__type} but json.__type is ${json.__type}`,
        );
        mergedMap[iid] = { ...mergedMap[iid], ...json };
      } else {
        mergedMap[iid] = json;
      }
    });
  }
  const data = {
    ...omit(lastBundle, ["map"]),
    map: mergedMap,
  } as Bundle;
  return {
    data,
    deletedIids: Array.from(deletedIids),
    modifiedComponentIids: Array.from(modifiedComponentIids),
  };
}

async function readSaveBundle(req: Request) {
  const isProtocol2 = clientSupportsWireProtocol2(
    req.headers[WIRE_PROTOCOL_HEADER],
  );
  const breakingSchemaMatches =
    isProtocol2 &&
    req.body.breakingSchemaVersion !== undefined &&
    req.body.breakingSchemaVersion === BREAKING_SCHEMA_VERSION;
  const schemaHashMatches =
    modelSchemaHash === req.body.modelSchemaHash ||
    req.body.modelSchemaHash === LEGACY_261_SCHEMA_HASH;
  if (isProtocol2 && req.body.breakingSchemaVersion !== undefined) {
    if (!breakingSchemaMatches) {
      throw new SchemaMismatchError();
    }
  } else if (!schemaHashMatches) {
    throw new SchemaMismatchError();
  }

  const db = userDbMgr(req);
  if (
    req.body.hostlessDataVersion !==
    (await db.getHostlessVersion()).versionCount
  ) {
    throw new SchemaMismatchError();
  }

  const latestBundleVersion = await getLastBundleVersion();
  let bundle: Bundle;
  if (breakingSchemaMatches || req.body.modelSchemaHash === LEGACY_261_SCHEMA_HASH) {
    // Compatible additive-optional client or legacy 261 client: parse directly
    // and normalize version without triggering a spurious OutdatedBundleError.
    bundle = parseBundle(req.body) as Bundle;
    bundle.version = latestBundleVersion;
  } else {
    try {
      bundle = getBundle(req.body, latestBundleVersion);
    } catch (e) {
      if (e instanceof OutdatedBundleError) {
        throw new SchemaMismatchError();
      }
      throw e;
    }
  }

  const latestModelVersion = await getCurrentModelVersion(
    req.txMgr || req.noTxMgr,
  );
  if (req.body.modelVersion !== latestModelVersion) {
    logger().info(
      `stale model version: ${req.body.modelVersion} !== ${latestModelVersion}`,
    );
    throw new SchemaMismatchError();
  }
  return {
    bundle,
    isProtocol2,
    isLegacy261Client: req.body.modelSchemaHash === LEGACY_261_SCHEMA_HASH,
  };
}

export async function tryMergeBranch(req: Request, res: Response) {
  const { projectId } = req.params;
  const {
    subject,
    pretend,
    resolution,
    autoCommitOnToBranch,
    description,
    tags,
  } = req.body as TryMergeRequest;

  const { commit } = await startTransaction(req, async () => {
    const mgr = userDbMgr(req);
    const mergeResult = pretend
      ? await mgr.previewMergeBranch({
          ...subject,
          resolution,
          autoCommitOnToBranch,
          excludeMergeStepFromResult: true,
        })
      : await mgr.tryMergeBranch({
          ...subject,
          resolution,
          autoCommitOnToBranch,
          description,
          tags,
          excludeMergeStepFromResult: true,
        });
    // Prevent attempting to serialize MergeStep (not serializable)
    delete mergeResult["mergeStep"];
    return commitTransaction({ mergeResult });
  });

  res.json(ensureType<TryMergeResponse>(commit.mergeResult));

  if (
    (commit.mergeResult.status === "can be merged" ||
      commit.mergeResult.status === "resolution accepted") &&
    commit.mergeResult.pkgVersion &&
    !pretend
  ) {
    await prefillPkgVersion(req, projectId, commit.mergeResult.pkgVersion);
  }
}

export async function saveProjectRev(req: Request, res: Response) {
  const { commit } = await startTransaction(req, async () => {
    // Validate against the schema version in the save transaction.
    const {
      bundle: incomingBundle,
      isProtocol2,
      isLegacy261Client,
    } = await readSaveBundle(req);

    const mgr = userDbMgr(req);
    const { projectId, branchId } = parseProjectBranchId(
      req.params.projectBranchId,
    );

    const aiReceipt = req.body.aiReceipt;
    if (aiReceipt) {
      const parsed = aiReceiptSchema.safeParse({
        sessionId: aiReceipt.sessionId,
        fence: aiReceipt.fence,
        result: aiReceipt.result,
      });
      if (!parsed.success || typeof aiReceipt.operationId !== "string") {
        throw new BadRequestError("Invalid AI save receipt.");
      }
      await recordAiReceipt(
        projectId,
        getUser(req).id,
        aiReceipt.operationId,
        parsed.data,
        ensure(req.txMgr, "Save transaction is required"),
      );
      const [previous] = await ensure(
        req.txMgr,
        "Save transaction is required",
      ).query(`SELECT "savedRevisionId" FROM ai_tool_call WHERE id=$1`, [
        aiReceipt.operationId,
      ]);
      if (previous?.savedRevisionId) {
        const rev = ensure(
          await mgr.tryGetProjectRevById(projectId, previous.savedRevisionId),
          "Saved AI revision is missing",
        );
        return commitTransaction({
          project: await mgr.getProjectById(projectId),
          rev,
        });
      }
    }
    const project = await mgr.getProjectById(projectId);

    if (project.isMainBranchProtected && !branchId) {
      throw new BadRequestError();
    }

    const mergedBundle: Bundle = await (async () => {
      if (req.body.incremental) {
        const rev = await mgr.getLatestProjectRev(projectId, { branchId });

        if (rev.revision + 1 !== +req.params.revision) {
          // Don't try to merge the bundles since the revision number is not
          // compatible (to avoid bundle reference errors that come from
          // concurrent editing conflicts).
          throw new ProjectRevisionError(
            `Tried saving revision ${+req.params.revision}, but expecting ${
              rev.revision + 1
            } since latest saved revision is ${rev.revision}`,
          );
        }

        const bundle = await getMigratedBundle(rev);
        // Migration returns a model owned by this request. Keep the incoming
        // field mask for the partial revision while merging into that model.
        const mergedData = { ...incomingBundle, map: bundle.map };
        const updatedMap = incomingBundle.map;
        Object.entries(updatedMap).forEach(([iid, partialInst]) => {
          if (!mergedData.map[iid]) {
            mergedData.map[iid] = partialInst;
          } else {
            assert(
              mergedData.map[iid].__type === partialInst.__type,
              `mergedData.map[${iid}] has type ${mergedData.map[iid].__type} but partialInst.__type is ${partialInst.__type}`,
            );
            Object.assign(mergedData.map[iid], partialInst);
          }
        });
        const toDeleteIids: string[] = req.body.toDeleteIids || [];
        toDeleteIids.forEach((iid) => delete mergedData.map[iid]);
        try {
          checkExistingReferences(mergedData);
        } catch (e) {
          Sentry.captureException(e);
          // If there are errors in references, it could be due to dangling
          // references pointing to invalid external deps after upgrading
          // a project dependency.  Not sure how they are dangling.  But we
          // try to remove those unreachable nodes here:
          removeUnreachableNodesFromBundle(mergedData);
          try {
            checkExistingReferences(mergedData);
          } catch (err) {
            // If there are still errors, then we give up :-/
            Sentry.captureException(err);
            throw new UnknownReferencesError();
          }
        }
        try {
          checkBundleFields(mergedData, undefined, {
            allowUnknownFields: isProtocol2,
          });
          checkRefsInBundle(mergedData);
        } catch (e) {
          Sentry.captureException(e);
          throw new BundleTypeError();
        }
        return mergedData;
      } else {
        if (isLegacy261Client) {
          try {
            const latestRev = await mgr.getLatestProjectRev(projectId, {
              branchId,
            });
            preserveFieldsAddedAfter261(parseBundle(latestRev), incomingBundle);
          } catch (e) {
            if (!(e instanceof NotFoundError)) {
              throw e;
            }
          }
        }
        checkBundleFields(incomingBundle, undefined, {
          allowUnknownFields: isProtocol2,
        });
        checkRefsInBundle(incomingBundle);
        return incomingBundle;
      }
    })();

    await moveBundleAssetsToS3(mergedBundle);

    // Prefer re using the bundle up to this point, so that it won't require running
    // multiple JSON.stringify()/JSON.parse() on large bundles
    const data = JSON.stringify(mergedBundle);

    req.promLabels.projectId = projectId;
    req.analytics.track(
      "Save project",
      {
        projectId: project.id,
        projectName: project.name,
        revision: +req.params.revision,
        branchId,
      },
      {
        sampleThreshold: 0.1,
      },
    );

    const rev = await mgr.saveProjectRev({
      projectId,
      data: data,
      revisionNum: +req.params.revision,
      branchId,
    });

    if (aiReceipt) {
      await ensure(req.txMgr, "Save transaction is required").query(
        `UPDATE ai_tool_call SET "savedRevisionId"=$2 WHERE id=$1`,
        [aiReceipt.operationId, rev.id],
      );
      const [{ runId }] = await ensure(
        req.txMgr,
        "Save transaction is required",
      ).query(`SELECT "runId" FROM ai_tool_call WHERE id=$1`, [
        aiReceipt.operationId,
      ]);
      const run = await lockAiRun(
        runId,
        ensure(req.txMgr, "Save transaction is required"),
      );
      run.task.savedRevision = rev.revision;
      await emitAiTask(
        ensure(req.txMgr, "Save transaction is required"),
        run.task,
      );
    }
    if (req.body.incremental) {
      // Reuse the merged bundle instead of parsing the full saved data again.
      const partial = JSON.stringify(
        pickPartialBundle(mergedBundle, incomingBundle),
      );

      const deletedIids: string[] = req.body.toDeleteIids || [];
      const modifiedComponentIids: string[] =
        req.body.modifiedComponentIids || [];

      await mgr.savePartialRevision({
        projectId,
        revisionNum: +req.params.revision,
        data: partial,
        deletedIids: JSON.stringify(deletedIids),
        branchId,
        projectRevisionId: rev.id,
        modifiedComponentIids: modifiedComponentIids,
      });
    } else {
      // If we're saving the entire bundle, it's better not to save it as an
      // incremental change, so we just clear the cached partial changes
      await mgr.clearPartialRevisionsCacheForProject(projectId, branchId);
    }

    return commitTransaction({
      project,
      rev,
    });
  });

  res.json({ rev: omit(commit.rev, "data") });

  // Broadcast to the new project revision to all listeners
  await broadcastProjectsMessage({
    room: `projects/${commit.project.id}`,
    type: "update",
    message: {
      projectId: commit.project.id,
      rev: mkRevisionBroadcastData(commit.rev),
    },
  });
}

export async function getCurrentModelVersion(em: EntityManager) {
  const conn = em.connection;
  const migrator = new MigrationExecutor(conn, em.queryRunner);
  const migrations = await migrator.getExecutedMigrations();
  return Math.max(
    -1,
    ...migrations.map((m) => (m.id === undefined ? -1 : m.id)),
  );
}

export async function listBranchesForProject(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const projectId = req.params.projectId as ProjectId;
  const branches = await mgr.listBranchesForProject(projectId);
  res.json(
    ensureType<ListBranchesResponse>({
      branches,
    }),
  );
}

export async function createBranch(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const projectId = req.params.projectId as ProjectId;
  const { name, sourceBranchId, base } = req.body as CreateBranchRequest;

  const branch = sourceBranchId
    ? await mgr.cloneBranch(sourceBranchId, { name })
    : await createBranchFromBase(mgr, projectId, name, base);
  res.json(
    ensureType<CreateBranchResponse>({
      branch,
    }),
  );
}

export async function deleteBranch(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const branchId = req.params.branchId as BranchId;
  await mgr.deleteBranch(branchId);
  res.json({});
}

export async function updateBranch(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const args = req.body as UpdateBranchRequest;
  const branchId = req.params.branchId as BranchId;
  const branch = await mgr.updateBranch(branchId, args);
  res.json({
    id: branch.id,
    name: branch.name,
    hostUrl: branch.hostUrl,
    status: branch.status,
  });
}

export async function setMainBranchProtection(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const projectId = req.params.projectId as ProjectId;
  await mgr.setMainBranchProtection(projectId, !!req.body.protected);
  res.json({});
}

export async function getProjectRev(req: Request, res: Response) {
  const { projectId, branchId } = parseProjectBranchId(req.params.projectBranchId);
  const startup = req.query.includeStartup === "true"
    ? loadProjectStartup(req, toOpaque(projectId))
    : undefined;
  const projectRead = async () => {
    const branches = startup ? await startup.branches : [];
    const { branchName } = startup ? parseQueryParams(req) : {};
    const namedBranch = branchName && branchName !== MainBranchId
      ? branches.find(branch => branch.name === branchName)
      : undefined;
    if (branchName && branchName !== MainBranchId && !namedBranch) {
      throw new BadRequestError("Branch not found");
    }
    return getProjectRevData(req, res, projectId, namedBranch?.id ?? branchId);
  };
  const [data, context] = await Promise.all([projectRead(), startup?.data]);
  res.json({
    ...data,
    ...(context ? { startup: { ...context, projectData: { projects: [data.project], perms: data.perms } } } : {}),
  });
}

async function getProjectRevData(req: Request, res: Response, projectId: string, branchId: BranchId | undefined) {
  const revisionId = req.query.revisionId
    ? JSON.parse(req.query.revisionId as string)
    : undefined;
  const revisionNum = req.query.revisionNum;
  if (revisionNum !== undefined) {
    logger().info(`revisionNum is ${revisionNum}. ${isString(revisionNum)}`);
  }
  const dontMigrateProject =
    !!req.query.dontMigrateProject &&
    (JSON.parse(req.query.dontMigrateProject as string) as boolean);
  const rawCachedHeader = req.headers["x-plasmic-cached-rev"];
  const rawCachedFingerprint =
    typeof rawCachedHeader === "string" && /^[a-f0-9]{64}$/.test(rawCachedHeader)
      ? rawCachedHeader
      : undefined;
  const wantsRevCache = req.headers["x-plasmic-rev-cache"] === "1" || !!rawCachedFingerprint;
  const canUseRevCache =
    !dontMigrateProject &&
    !req.headers["x-plasmic-presentation-code"] &&
    revisionNum === undefined &&
    revisionId === undefined;
  const mgr = userDbMgr(req);
  const branch = branchId ? await mgr.getBranchById(branchId) : undefined;
  const project = await mgr.getProjectById(projectId);
  req.promLabels.projectId = projectId;
  const timings: string[] = [];
  const timed = async <T>(name: string, task: () => Promise<T>) => {
    const start = performance.now();
    try { return await task(); }
    finally { timings.push(`${name};dur=${(performance.now() - start).toFixed(1)}`); }
  };
  const revision = timed("revision", () => revisionNum !== undefined || revisionId
    ? mgr.getProjectRevision(projectId, revisionNum !== undefined ? +revisionNum : ensure(revisionId, "Missing revision"), branchId)
    : mgr.getLatestProjectRev(projectId, { branchId }));
  const modelVersionPromise = getCurrentModelVersion(req.txMgr || req.noTxMgr);
  const hostlessVersionPromise = mgr.getHostlessVersion();
  let revFingerprint: string | undefined;
  let revCacheStatus: "hit" | "clean" | "miss" | "skip" = "skip";
  const [rev, perms, depPkgs, modelVersion, hostlessVersion, owner, latestRevisionSynced, appAuthConfig] = await Promise.all([
    revision,
    timed("permissions", async () => {
      const permissions = await mgr.getPermissionsForProject(projectId);
      return project.readableByPublic ? permissions.filter((perm) => accessLevelRank(perm.accessLevel) >= accessLevelRank("commenter")) : permissions;
    }),
    timed("dependencies", async () => {
      const loadedRevision = await revision;
      if (canUseRevCache && typeof loadedRevision.data === "string") {
        const [mv, hv, lbv] = await Promise.all([
          modelVersionPromise,
          hostlessVersionPromise,
          getLastBundleVersion(),
        ]);
        const rawFingerprint = computeRawRevFingerprint({
          revId: loadedRevision.id,
          revision: loadedRevision.revision,
          branchId,
          modelVersion: mv,
          hostlessDataVersion: hv.versionCount,
          lastBundleVersion: lbv,
          autoUpgradeHostless: !!DEVFLAGS.autoUpgradeHostless,
          hostLessWorkspaceId: DEVFLAGS.hostLessWorkspaceId,
          data: loadedRevision.data,
        });
        const cachedClean = getVerifiedCleanRev(rawFingerprint);
        if (cachedClean) {
          revFingerprint = cachedClean.fingerprint;
          revCacheStatus = rawCachedFingerprint === cachedClean.fingerprint ? "hit" : "clean";
          if (cachedClean.directDeps.length === 0) {
            return [];
          }
          return loadDepPackages(
            mgr,
            { deps: [...cachedClean.directDeps] } as any,
            { dontMigrateBundle: false, extendTokens: false },
          );
        }
        const rawDataBefore = loadedRevision.data;
        const loadedBundle = await getMigratedBundle(loadedRevision);
        const migratedInPlace = loadedRevision.data !== rawDataBefore;
        const deps = await loadDepPackages(mgr, loadedBundle, {
          dontMigrateBundle: false,
          extendTokens: false,
        });
        if (!migratedInPlace) {
          revFingerprint = rawFingerprint;
          setVerifiedCleanRev(rawFingerprint, {
            directDeps: Object.freeze(Array.isArray(loadedBundle.deps) ? [...loadedBundle.deps] : []),
            fingerprint: rawFingerprint,
          });
          revCacheStatus = rawCachedFingerprint === rawFingerprint ? "hit" : "miss";
        }
        return deps;
      }
      return loadDepPackages(mgr, dontMigrateProject ? JSON.parse(loadedRevision.data) : await getMigratedBundle(loadedRevision), { dontMigrateBundle: dontMigrateProject, extendTokens: !!req.headers["x-plasmic-presentation-code"] });
    }),
    modelVersionPromise,
    hostlessVersionPromise,
    project.createdById ? timed("owner", () => mgr.tryGetUserById(ensure(project.createdById, "Missing project owner"))) : Promise.resolve(undefined),
    getLatestRevisionSynced(mgr, projectId),
    mgr.getPublicAppAuthConfig(projectId),
  ]);
  const hostlessDataVersion = hostlessVersion.versionCount;
  if (!project.createdById) {
    const actorId = mgr.tryGetNormalActorId();
    if (actorId && !project.workspaceId) {await mgr.claimPublicProject(project.id, actorId);}
  }
  const hasAppAuth = !!appAuthConfig;
  const appAuthProvider = appAuthConfig?.provider;
  const isRevCacheHit =
    canUseRevCache &&
    !!rawCachedFingerprint &&
    !!revFingerprint &&
    rawCachedFingerprint === revFingerprint;
  timings.push(`revCache;desc="${revCacheStatus}"`);
  res.append("Server-Timing", timings.join(", "));

  req.analytics.track("Open project", {
    projectId: project.id,
    projectName: project.name,
    revision: rev.revision,
    branchId,
    branchName: branch?.name,
  });
  const isProtocol2 = clientSupportsWireProtocol2(
    req.headers[WIRE_PROTOCOL_HEADER],
  );
  const responseRev = isRevCacheHit
    ? omitRevisionData(rev)
    : !isProtocol2 && typeof rev.data === "string"
      ? { ...rev, data: projectBundleForLegacy261(rev.data) }
      : rev;
  const responseDepPkgs = isProtocol2
    ? depPkgs
    : depPkgs.map((dep) =>
        typeof (dep as any).model === "string"
          ? { ...dep, model: projectBundleForLegacy261((dep as any).model) }
          : dep,
      );
  return {
    rev: responseRev,
    project: mkApiProject(project),
    perms,
    depPkgs: responseDepPkgs,
    modelVersion,
    hostlessDataVersion,
    owner,
    latestRevisionSynced,
    hasAppAuth,
    appAuthProvider,
    isMainBranchProtected: !!project.isMainBranchProtected,
    ...(wantsRevCache && revFingerprint ? { revFingerprint } : {}),
    ...(isRevCacheHit ? { revCached: true } : {}),
  };
}

export async function getProjectRevWithoutData(req: Request, res: Response) {
  const revisionId = req.query.revisionId
    ? JSON.parse(req.query.revisionId as string)
    : undefined;
  const branchId = req.query.branchId
    ? JSON.parse(req.query.branchId as string)
    : undefined;
  const mgr = userDbMgr(req);
  const projectId = req.params.projectId;
  const project = await mgr.getProjectById(projectId);
  req.promLabels.projectId = projectId;
  const rev = omit(
    revisionId
      ? await mgr.getProjectRevision(
          projectId,
          revisionId,
          branchId ? branchId : undefined,
        )
      : await mgr.getLatestProjectRev(
          projectId,
          branchId ? { branchId } : undefined,
        ),
    "data",
  );
  const perms = project.readableByPublic
    ? (await mgr.getPermissionsForProject(projectId)).filter((perm) => {
        return (
          accessLevelRank(perm.accessLevel) >= accessLevelRank("commenter")
        );
      })
    : await mgr.getPermissionsForProject(projectId);
  res.json(
    ensureType<ProjectRevWithoutDataResponse>({
      rev,
      project: mkApiProject(project),
      perms,
    }),
  );
}

export async function getFullProjectData(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const projectId = req.params.projectId as ProjectId;
  const branchIdOrNamesVersioned = JSON.parse(
    req.query.branchIds as string,
  ) as string[];
  const { branches, pkgVersions, project, revisions, commitGraph } =
    await mgr.getProjectAndBranchesByIdOrNames(
      projectId,
      branchIdOrNamesVersioned,
    );
  const revBundles = await Promise.all(
    revisions.map((rev) => getMigratedBundle(rev)),
  );
  const pkgVersionBundles = await Promise.all(
    pkgVersions.map((pkgVersion) => getMigratedBundle(pkgVersion)),
  );
  const deps = await loadDepPackages(mgr, [
    ...revBundles,
    ...pkgVersionBundles,
  ]);
  res.json(
    ensureType<ProjectFullDataResponse>({
      branches: branches.map((branch) => ({
        id: branch.id,
        name: branch.name,
      })),
      pkgVersions: await Promise.all(
        [...deps, ...pkgVersions].map(async (pkgVersion) => ({
          id: pkgVersion.id,
          data: await getMigratedBundle(pkgVersion),
          projectId: (await mgr.getPkgById(pkgVersion.pkgId)).projectId,
          version: pkgVersion.version,
          branchId: (pkgVersion.branchId as BranchId) ?? MainBranchId,
        })),
      ),
      project: {
        id: project.id,
        name: project.name,
        commitGraph,
      },
      revisions: await Promise.all(
        revisions.map(async (rev) => ({
          branchId: rev.branchId ?? MainBranchId,
          data: await getMigratedBundle(rev),
        })),
      ),
    }),
  );
}

export async function updateProject(req: Request, res: Response) {
  const projectId = req.params.projectId;
  const data: SetSiteInfoReq = req.body;

  const { commit, rollback } = await startTransaction(req, async () => {
    const mgr = userDbMgr(req);
    if (data.workspaceId) {
      // Refresh Stripe state to verify the move is to a paid team.
      const destination = await mgr.getWorkspaceById(data.workspaceId);
      await checkStripeSubscription(req, getEntitledTeam(destination.team));
    }
    const project = await mgr.updateProject(
      {
        id: projectId,
        ...data,
      },
      data.regenerateSecretApiToken,
    );
    // Only return the secret token to callers who asked to regenerate it, which
    // requires "editor". Returning it on every update would leak it to "content"
    // collaborators who renames the project.
    const regeneratedSecretApiToken: string | undefined =
      data.regenerateSecretApiToken
        ? (project.secretApiToken ?? undefined)
        : undefined;

    req.promLabels.projectId = project.id;
    const apiProject = mkApiProject(project);
    const perms = project.readableByPublic
      ? (await mgr.getPermissionsForProject(projectId)).filter((perm) => {
          return (
            accessLevelRank(perm.accessLevel) >= accessLevelRank("commenter")
          );
        })
      : await mgr.getPermissionsForProject(projectId);
    const owner = project.createdById
      ? await mgr.getUserById(project.createdById)
      : undefined;
    const latestRevisionSynced = await getLatestRevisionSynced(mgr, projectId);
    const affectedResourceIds = [
      createTaggedResourceId("project", project.id),
      ...(apiProject.teamId
        ? [createTaggedResourceId("team", apiProject.teamId)]
        : []),
    ];

    if (data.workspaceId) {
      await mgr.moveAppAuthToWorkspace(
        projectId as ProjectId,
        data.workspaceId,
      );
    }

    const response: UpdateProjectResponse = {
      project: apiProject,
      perms,
      owner,
      latestRevisionSynced,
      regeneratedSecretApiToken,
    };

    // Bypass paywall if project is not being moved to a different workspace.
    const paywall = data.workspaceId
      ? await maybeTriggerPaywall(req, affectedResourceIds, {}, response)
      : passPaywall(response);
    if (paywall.paywall === "pass") {
      return commitTransaction(paywall);
    } else {
      return rollbackTransaction(paywall);
    }
  });

  const response: MayTriggerPaywall<UpdateProjectResponse> = rollback ?? commit;
  res.json(response);
}

export async function updateHostUrl(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const data = req.body as UpdateHostUrlRequest;
  const projectId = req.params.projectId;
  if (
    !("hostUrl" in data) ||
    (data.hostUrl != null && !isString(data.hostUrl))
  ) {
    throw new BadRequestError(
      `Unexpected hostUrl to be of type ${typeof data.hostUrl}`,
    );
  }
  logger().info(`Updating project ${projectId} hostUrl ${data.hostUrl}`);
  if (data.branchId == null) {
    const project = await mgr.updateProject({
      id: projectId,
      hostUrl: data.hostUrl,
    });
    res.json(
      ensureType<UpdateHostUrlResponse>({
        hostUrl: project.hostUrl,
        branchId: null,
        updatedAt: project.updatedAt,
      }),
    );
  } else {
    const branch = await mgr.updateBranch(data.branchId, {
      hostUrl: data.hostUrl,
    });
    if (branch.projectId !== projectId) {
      throw new NotFoundError(`Branch with ID ${data.branchId} not found`);
    }
    res.json(
      ensureType<UpdateHostUrlResponse>({
        hostUrl: branch.hostUrl,
        branchId: branch.id,
        updatedAt: branch.updatedAt,
      }),
    );
  }
}

const _ProofSafeDelete: ProofSafeDelete = toOpaque({
  SafeDelete: "SafeDelete",
});

/**
 * Delete a project while performing clean-up of any associated external resources.
 *
 * Currently this just means freeing up domains from Verce
 *
 * Note that this is not reverted by restoreProject().
 */
export async function doSafelyDeleteProject(
  dbMgr: DbMgr,
  projectId: ProjectId,
) {
  await onProjectDelete(dbMgr, projectId);
  await dbMgr.deleteProject(projectId, _ProofSafeDelete);
}

export async function deleteProject(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  await doSafelyDeleteProject(mgr, toOpaque(req.params.projectId));
  req.promLabels.projectId = req.params.projectId;
  res.json({ deletedId: req.params.projectId });
}

export async function removeSelfPerm(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  await mgr.removeSelfPerm(req.params.projectId);
  res.json({});
}

export async function getLatestBundleVersion(req: Request, res: Response) {
  const version = clientSupportsWireProtocol2(req.headers[WIRE_PROTOCOL_HEADER])
    ? await getLastBundleVersion()
    : LEGACY_261_BUNDLE_VERSION;
  res.json({ latestBundleVersion: version });
}

export async function getLatestPlumePkg(req: Request, res: Response) {
  const mgr = superDbMgr(req);
  const pkg = await mgr.getLatestPlumePkgVersion();
  res.json({ pkg });
}

export async function getPlumePkg(req: Request, res: Response) {
  const mgr = superDbMgr(req);
  const version = await getLastBundleVersion();
  const etag = `W/"plume-pkg-model-resource-v1-${REAL_PLUME_VERSION}-${version}"`;

  if (checkEtagSkippable(req, res, etag)) {
    return;
  }

  const pkg = await mgr.getPlumePkgVersion();
  res.json(await getPkgWithDeps(mgr, pkg));
}

export async function getPlumePkgVersionStrings(req: Request, res: Response) {
  const mgr = superDbMgr(req);
  const versionStrings = await mgr.getPlumePkgVersionStrings();
  res.json({ versions: versionStrings });
}

export async function getPkgByProjectId(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const projectId = req.params.projectId;
  const pkg = await mgr.getPkgByProjectId(projectId);
  req.promLabels.projectId = projectId;
  res.json({ pkg });
}

export async function createPkgByProjectId(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const projectId = req.params.projectId;
  const pkg = await mgr.createPkgByProjectId(projectId);
  req.promLabels.projectId = projectId;
  res.json({ pkg });
}

async function getPkgWithDeps(
  mgr: DbMgr,
  pkg: PkgVersion,
  meta?: boolean,
  opts?: { dontMigrateProject?: boolean },
) {
  const bundle: Bundle = opts?.dontMigrateProject
    ? JSON.parse(pkg.model)
    : await getMigratedBundle(pkg);
  const depPkgs = await loadDepPackages(mgr, bundle);

  // Ensure deps pkg bundles are up to date.
  await Promise.all(depPkgs.map((depPkg) => getMigratedBundle(depPkg)));
  const result = meta
    ? {
        pkg: omit(pkg, "model"),
        depPkgs: map(depPkgs, (v) => omit(v, "model")),
      }
    : {
        pkg,
        depPkgs,
      };
  return result;
}

async function getPkgVersionEtag(
  req: Request,
  pkgId: string,
  pkgVersion: string,
) {
  const mgr = superDbMgr(req);
  const bundleVersion = await getLastBundleVersion();
  const hostlessHash = await getHostlessDataVersionsHash(mgr);
  return `W/"${req.devflags.eTagsVersionPrefix}-model-resource-v1-${pkgId}-${pkgVersion}-${bundleVersion}-${hostlessHash}"`;
}

export async function getPkgVersionByProjectId(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const { projectId } = req.params;
  const { version } = parseQueryParams(req);
  const pkg = await mgr.getPkgByProjectId(projectId);
  assert(
    pkg,
    "No package found for projectId. Project has no published version",
  );

  if (!pkg) {
    throw new BadRequestError("Missing sysname or projectId");
  }

  // Database row order is not version order. Resolve latest using the same
  // semver selection as upgrades and the registration-code endpoint.
  const pkgVersion = await mgr.getPkgVersion(pkg.id, version);
  const chosenVersion = pkgVersion.version;

  const etag = await getPkgVersionEtag(req, pkg.id, chosenVersion);

  if (checkEtagSkippable(req, res, etag)) {
    return;
  }

  res.json({
    ...(await getPkgWithDeps(mgr, pkgVersion, false)),
    etag,
  });
}

export async function getPkgVersion(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const pkgId: string = req.params.pkgId;
  const version: string | undefined = req.query.version
    ? JSON.parse(req.query.version as string)
    : undefined;
  const meta: boolean | undefined = req.query.meta
    ? JSON.parse(req.query.meta as string)
    : undefined;
  const branchId = req.query.branchId
    ? JSON.parse(req.query.branchId as string)
    : undefined;
  const dontMigrateProject = !!req.query.dontMigrateProject;

  const pkg = await mgr.getPkgVersion(
    pkgId,
    version,
    undefined,
    branchId ? { branchId } : undefined,
  );

  const etag = await getPkgVersionEtag(req, pkgId, pkg.version);

  if (checkEtagSkippable(req, res, etag)) {
    return;
  }

  res.json({
    ...(await getPkgWithDeps(mgr, pkg, meta, { dontMigrateProject })),
    etag,
  });
}

export async function listUnpublishedProjectRevisions(
  req: Request,
  res: Response,
) {
  const mgr = userDbMgr(req);
  const projectId = req.params.projectId;
  const branchId = req.query.branchId
    ? JSON.parse(req.query.branchId as string)
    : undefined;
  const revisionNumGt = req.query.revisionNumGt
    ? parseInt(req.query.revisionNumGt as string)
    : undefined;

  const pkg = await mgr.getPkgByProjectId(projectId);
  // tryGetPkgVersion to avoid throwing when the branch has no published pkg version yet
  const latest = pkg
    ? await mgr.tryGetPkgVersion(pkg.id, undefined, undefined, {
        branchId,
      })
    : null;
  const revisions = await mgr.listProjectRevisions(projectId, {
    branchId,
    createdAtGt: latest?.createdAt,
    includeData: false,
    revisionNumGt,
    limit: 50,
  });

  res.json({
    revisions,
  });
}

export async function getProjectRevision(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const revisionId: string = req.params.revisionId;
  const projectId: string = req.params.projectId;

  const projectRev = ensure(
    await mgr.tryGetProjectRevById(projectId, revisionId),
    "Project revision should exist",
  );
  const bundle = parseBundle(projectRev);
  const depPkgs = await loadDepPackages(mgr, bundle);

  const isProtocol2 = clientSupportsWireProtocol2(
    req.headers[WIRE_PROTOCOL_HEADER],
  );
  res.json({
    depPkgs: isProtocol2
      ? depPkgs
      : depPkgs.map((dep) =>
          typeof (dep as any).model === "string"
            ? { ...dep, model: projectBundleForLegacy261((dep as any).model) }
            : dep,
        ),
    rev:
      !isProtocol2 && typeof projectRev.data === "string"
        ? { ...projectRev, data: projectBundleForLegacy261(projectRev.data) }
        : projectRev,
  });
}

export async function revertProjectToRevision(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const projectId = req.params.projectId;
  const revisionId = req.body.revisionId;
  const branchId = req.body.branchId;
  const { commit } = await startTransaction(req, async () => {
    const rev = await mgr.revertProjectRev(projectId, revisionId, branchId);
    return commitTransaction({ rev });
  });
  res.json({ projectId });
  await broadcastProjectsMessage({
    room: `projects/${projectId}`,
    type: "update",
    message: {
      projectId,
      rev: mkRevisionBroadcastData(commit.rev),
    },
  });
}

export async function computeNextProjectVersion(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const projectId = req.params.projectId;
  const body = uncheckedCast<NextPublishVersionRequest>(req.body);
  res.json(
    await mgr.computeNextProjectVersion(
      projectId as ProjectId,
      body.revisionNum,
      body.branchId,
    ),
  );
}

export async function prefillPkgVersion(
  req: Request,
  projectId: string,
  pkgVersion: Pick<PkgVersion, "id" | "version" | "pkgId" | "branchId">,
) {
  // Take this opportunity to fire off a pre-fill request to codegen-origin
  logger().info(
    `Pre-filling for ${projectId}@${pkgVersion.version} against ${req.devflags.codegenOriginHost}`,
  );
  try {
    const fetchResponse = await fetch(
      `${req.devflags.codegenOriginHost}/api/v1/loader/code/prefill/${pkgVersion.id}`,
      {
        method: "POST",
      },
    );
    if (fetchResponse.status !== 200) {
      throw new Error(await fetchResponse.text());
    }
  } catch (err) {
    await req.con.transaction(async (entMgr) => {
      logger().error(
        `Error pre-filling ${projectId}@${pkgVersion.version}; marking as pre-filled anyway`,
        err,
      );
      const superMgr = new DbMgr(entMgr, SUPER_USER);
      await superMgr.updatePkgVersion(
        pkgVersion.pkgId,
        pkgVersion.version,
        pkgVersion.branchId,
        {
          isPrefilled: true,
        },
      );
    });
  }
}

export async function publishProject(req: Request, res: Response) {
  const projectId = req.params.projectId;
  const body = uncheckedCast<PublishProjectRequest>(req.body);
  if (body.version && !semver.valid(body.version)) {
    throw new BadRequestError(
      `Invalid publish version; please use a valid semver version like "1.2.3".`,
    );
  }

  const { commit, rollback } = await startTransaction(req, async () => {
    const mgr = userDbMgr(req);
    logger().info(`Publishing project ${projectId}...`);
    const { pkgVersion, usedSiteFeatures } = await mgr.publishProject(
      projectId,
      body.version,
      body.tags,
      body.description,
      body.revisionNum,
      body.hostLessPackage,
      body.branchId,
    );
    req.promLabels.projectId = projectId;
    const project = await mgr.getProjectById(projectId);
    req.analytics.track("Publish project", {
      projectId: projectId,
      projectName: project.name,
      pkgId: req.params.pkgId,
    });
    const affectedResourceIds = [
      createTaggedResourceId("project", projectId),
      ...(project.workspace?.teamId
        ? [createTaggedResourceId("team", project.workspace?.teamId)]
        : []),
    ];

    const paywall = await maybeTriggerPaywall(
      req,
      affectedResourceIds,
      {
        [projectId]: [...usedSiteFeatures],
      },
      { pkg: omit(pkgVersion, "model") },
      undefined,
      {
        verifyMonthlyViews: req.devflags.verifyMonthlyViews,
      },
    );
    if (paywall.paywall === "pass") {
      return commitTransaction({ paywall, pkgVersion });
    } else {
      return rollbackTransaction(paywall);
    }
  });

  const response: PublishProjectResponse = rollback ?? commit.paywall;
  res.json(response);

  if (commit) {
    logger().info(`Publishing project ${projectId}... done`);

    await prefillPkgVersion(req, projectId, commit.pkgVersion);

    // Broadcast to publish listeners
    logger().info(
      `Broadcasting publish event for ${projectId}@${commit.pkgVersion.version}`,
    );
    await broadcastProjectsMessage({
      room: `projects/${projectId}`,
      type: "publish",
      message: { projectId, ...omit(commit.pkgVersion, "model") },
    });
  }
}

export async function getPkgVersionPublishStatus(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const projectId = req.params.projectId;
  req.promLabels.projectId = projectId;
  const projectApiToken = await mgr.validateOrGetProjectApiToken(projectId);
  const loaderPubilshments = await mgr.getRecentLoaderPublishments(projectId);
  const pkgVersionId = req.params.pkgVersionId;
  const pkgVersion = await mgr.getPkgVersionById(pkgVersionId);

  let isRedirectingToLatest = false;

  if (loaderPubilshments.length > 0) {
    // We validate if we are redirecting to a version that is bigger than the
    // version of `pkgVersion`, if we aren't than we consider that the prefilling
    // is not finished yet
    const redirectRes = await fetch(
      `${getCodegenUrl()}/api/v1/loader/code/published?projectId=${projectId}`,
      {
        redirect: "manual",
        headers: {
          "x-plasmic-api-project-tokens": `${projectId}:${projectApiToken}`,
        },
      },
    );

    let redirectLocation = redirectRes.headers.get("location");

    // Handle special case for polyfill projects that return 200 with JSON body
    // instead of a redirect (see PLA-12576)
    if (!redirectLocation && redirectRes.status === 200) {
      try {
        const jsonBody = await redirectRes.json();
        if (jsonBody.redirectUrl) {
          redirectLocation = jsonBody.redirectUrl;
        }
      } catch (e) {
        // If JSON parsing fails, continue without redirect location
      }
    }

    if (redirectLocation) {
      try {
        const decodedUri = decodeURIComponent(redirectLocation);
        const redirectProjectId = new URL(decodedUri).searchParams.get(
          "projectId",
        );
        const redirectProjectVersion =
          redirectProjectId && redirectProjectId.split("@")[1];

        if (
          redirectProjectVersion &&
          semver.satisfies(redirectProjectVersion, `>=${pkgVersion.version}`)
        ) {
          isRedirectingToLatest = true;
        }
      } catch (e) {
        // if we catch an error while decoding the url, we are going to consider that
        // that the redirection is successful The exception is going to be sent to
        // sentry
        isRedirectingToLatest = true;
        Sentry.captureException(e);
      }
    }
  } else {
    isRedirectingToLatest = true;
  }

  res.json({
    status:
      (pkgVersion.isPrefilled == null || pkgVersion.isPrefilled) &&
      isRedirectingToLatest
        ? "ready"
        : "pre-filling",
  });
}

export async function listPkgVersionsWithoutData(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const pkgId = req.params.pkgId;
  const branchId =
    req.query.branchId != null
      ? (JSON.parse(req.query.branchId as string) as BranchId)
      : undefined;
  const pkgVersions = await mgr.listPkgVersions(pkgId, {
    includeData: false,
    branchId,
  });
  res.json({ pkgVersions: ensureType<PkgVersionInfoMeta[]>(pkgVersions) });
}

export async function updatePkgVersion(req: Request, res: Response) {
  const pkgId = req.params.pkgId;
  const version = req.body.version;
  const branchId = req.body.branchId;
  const rawPkgVersion = req.body.pkg ?? {};
  // Note: The only thing users can modify from API is "tags" and "description" at the moment
  const toMerge = pick(rawPkgVersion, ["tags", "description"]);

  const { commit } = await startTransaction(req, async () => {
    const mgr = userDbMgr(req);
    const oldPkgVersion = await mgr.getPkgVersion(pkgId);
    const pkgVersion = await mgr.updatePkgVersion(
      pkgId,
      version,
      branchId,
      toMerge,
    );

    return commitTransaction({ oldPkgVersion, pkgVersion });
  });

  res.json({ pkg: commit.pkgVersion });

  if (!arrayEqIgnoreOrder(commit.oldPkgVersion.tags, commit.pkgVersion.tags)) {
    // Broadcast to publish listeners

    const projectId = (await userDbMgr(req).getPkgById(commit.pkgVersion.pkgId))
      .projectId;

    logger().info(
      `Broadcasting publish event for ${projectId}@${commit.pkgVersion.version} because of tags change`,
    );
    await broadcastProjectsMessage({
      room: `projects/${projectId}`,
      type: "publish",
      message: { projectId: projectId, ...omit(commit.pkgVersion, "model") },
    });
  }
}

async function getFormattedStyleConfig(
  opts: SetRequired<Partial<ExportOpts>, "targetEnv">,
) {
  const sc = exportStyleConfig(opts);
  const formattedRules = await Prettier.format(sc.defaultStyleCssRules, {
    parser: "css",
  });
  sc.defaultStyleCssRules = formattedRules;
  return sc;
}

export async function revertToVersion(req: Request, res: Response) {
  const projectId = req.params.projectId as ProjectId;
  const { branchId, pkgId, version } = req.body as {
    branchId: BranchId | undefined;
    pkgId: string;
    version: string;
  };

  const { commit } = await startTransaction(req, async () => {
    const mgr = userDbMgr(req);
    assert(
      (await mgr.getPkgByProjectId(projectId))?.id === pkgId,
      () => `projectId doesn't match pkgId`,
    );

    const latestRev = await mgr.getLatestProjectRev(projectId, { branchId });

    const pkgVersion = await mgr.getPkgVersion(pkgId, version, undefined, {
      branchId,
    });

    const bundler = new Bundler();
    const projectDep = await unbundlePkgVersion(mgr, bundler, pkgVersion);
    const data = bundler.bundle(
      projectDep.site,
      pkgVersion.id,
      await getLastBundleVersion(),
    );

    const project = await mgr.getProjectById(projectId);
    req.promLabels.projectId = projectId;
    req.analytics.track("Revert project to version", {
      projectId: project.id,
      projectName: project.name,
      branchId,
      version,
    });

    const rev = await mgr.saveProjectRev({
      projectId,
      revisionNum: latestRev.revision + 1,
      data: JSON.stringify(data),
      branchId,
    });

    // Update commit graph
    await mgr.updateCommitGraphForProject(projectId, (dag) => {
      dag.branches[branchId ?? MainBranchId] = pkgVersion.id;
    });

    return commitTransaction({ rev });
  });

  res.json({ rev: omit(commit.rev, "data") });

  // Broadcast to the new project revision to all listeners
  await broadcastProjectsMessage({
    room: `projects/${projectId}`,
    type: "update",
    message: {
      projectId: projectId,
      rev: mkRevisionBroadcastData(commit.rev),
    },
  });
}

export async function genStyleConfig(req: Request, res: Response) {
  res.json(
    await getFormattedStyleConfig({
      targetEnv: "codegen",
      stylesOpts: req.body,
    }),
  );
}

/**
 * Resolves a single project
 * Pre-condition: We assume the dependency tree is internally consistent,
 * so `conflicts` will always be empty
 */
async function doResolveSync(
  userMgr: DbMgr,
  superMgr: DbMgr,
  bundler: Bundler,
  projectId: string,
  branchName: string | undefined,
  versionRangeOrTag: string,
  componentIdOrNames: readonly string[] | undefined,
  recursive?: boolean,
  maybeProjectApiToken?: string,
): Promise<VersionResolution> {
  const projectApiToken = await userMgr.validateOrGetProjectApiToken(
    projectId,
    maybeProjectApiToken,
  );

  // Currently, just supporting getting the "latest" for branches
  if (branchName) {
    if (versionRangeOrTag === "latest") {
      versionRangeOrTag = branchName === "main" ? "latest" : branchName;
    }
  }

  const { version, site } =
    await superMgr.tryGetPkgVersionByProjectVersionOrTag(
      bundler,
      projectId,
      versionRangeOrTag,
    );

  const result: VersionResolution = {
    projects: [],
    dependencies: [],
    conflicts: [],
  };
  const getMeta = async (
    metaProjectId: string,
    metaProjectApiToken: string,
    metaVersion: string,
    metaProjectName: string,
    metaSite: Site,
  ) => {
    const meta: ProjectVersionMeta = {
      projectId: metaProjectId,
      projectApiToken: metaProjectApiToken,
      version: metaVersion,
      projectName: metaProjectName,
      componentIds: localComponents(metaSite)
        .filter((c) => isPlasmicComponent(c))
        .map((c) => c.uuid),
      iconIds: localIcons(metaSite).map((i) => i.uuid),
      dependencies: {},
    };
    const depToVersion: Dict<string> = {};
    for (const d of metaSite.projectDependencies) {
      const pkg = await superMgr.getPkgById(d.pkgId);
      const apiToken = await superMgr.validateOrGetProjectApiToken(
        pkg.projectId,
      );
      depToVersion[pkg.projectId] = d.version;
      if (recursive) {
        result.dependencies.push(
          await getMeta(pkg.projectId, apiToken, d.version, pkg.name, d.site),
        );
      }
    }
    meta.dependencies = depToVersion;
    return meta;
  };

  // Add top-level project
  const project = await superMgr.getProjectById(projectId);
  result.projects.push(
    await getMeta(projectId, projectApiToken, version, project.name, site),
  );

  // By default we return all components/icons
  // If we want to apply a filter, start with specified components
  //  and crawl references
  if (componentIdOrNames) {
    const components = new Set<Component>();
    site.components
      .filter(
        (c) =>
          isPlasmicComponent(c) &&
          (componentIdOrNames.includes(c.uuid) ||
            componentIdOrNames.includes(c.name)),
      )
      .forEach((root) => {
        components.add(root);
        componentToDeepReferenced(root).forEach((c) => components.add(c));
      });
    const icons = extractUsedIconAssetsForComponents(
      site,
      Array.from(components),
    );
    // Filter out non-referenced components/icons
    const allowedComponentIds = Array.from(components).map((c) => c.uuid);
    const allowedIconIds = Array.from(icons).map((i) => i.uuid);
    const filterFn = (p: ProjectVersionMeta) => {
      return {
        ...p,
        componentIds: p.componentIds.filter((c) =>
          allowedComponentIds.includes(c),
        ),
        iconIds: p.iconIds.filter((c) => allowedIconIds.includes(c)),
      };
    };
    result.projects = result.projects.map(filterFn);
    result.dependencies = result.dependencies.map(filterFn);
    result.conflicts = result.conflicts.map(filterFn);
  }

  return result;
}

export async function resolveSync(req: Request, res: Response) {
  // Resolve performs its own auth checks using the project API tokens inside
  // body.projects.
  const umgr = userDbMgr(req);
  const smgr = superDbMgr(req);
  const { projects: projectParams, recursive }: ResolveSyncRequest = req.body;
  const metas: VersionResolution[] = await Promise.all(
    projectParams.map((p) =>
      doResolveSync(
        umgr,
        smgr,
        req.bundler,
        p.projectId,
        p.branchName,
        p.versionRange,
        p.componentIdOrNames,
        recursive,
        p.projectApiToken,
      ),
    ),
  );
  const projects = metas.flatMap((m) => m.projects);
  const dependencies = metas.flatMap((m) => m.dependencies);
  const conflicts = metas.flatMap((m) => m.conflicts);
  res.json({ projects, dependencies, conflicts });
}

export async function requiredPackages(req: Request, res: Response) {
  res.json(requiredPackageVersions);
}

const _latestCodegenVersion = "0.0.3";
export async function latestCodegenVersion(req: Request, res: Response) {
  res.json(_latestCodegenVersion);
}

export async function genCode(req: Request, res: Response) {
  const mgr = userDbMgr(req);

  const scheme: "plain" | "blackbox" =
    req.query["export"] === "true" ? "plain" : "blackbox";

  if (req.body.cliVersion) {
    // This is an obsolete check, so ask client to upgrade
    req.analytics.track("Stale codegen", {
      cliVersion: req.body.cliVersion,
      requiredCliVersion: requiredPackageVersions["@plasmicapp/cli"],
      projectId: req.params.projectId,
    });
    throw new StaleCliError(
      `Your version of @plasmicapp/cli is out of date.  Please upgrade to the latest version.`,
    );
  }
  const platform =
    req.body.platform === "nextjs" ||
    req.body.platform === "tanstack"
      ? req.body.platform
      : "react";
  const platformVersion = req.body.platformVersion;
  const platformOptions = req.body.platformOptions || {};
  const project = await mgr.getProjectById(req.params.projectId);
  req.promLabels.projectId = project.id;
  const exportOpts: ExportOpts = {
    platform,
    platformVersion,
    platformOptions,
    lang: "ts",
    relPathFromImplToManagedDir: ".",
    relPathFromManagedToImplDir: ".",
    forceAllProps: false,
    forceRootDisabled: false,
    imageOpts: req.body.imageOpts ?? { scheme: "inlined" },
    stylesOpts: req.body.stylesOpts ?? { scheme: "css" },
    codeOpts: req.body.codeOpts ?? { reactRuntime: "classic" },
    fontOpts: req.body.fontOpts ?? { scheme: "import" },
    codeComponentStubs: false,
    skinnyReactWeb: false,
    skinny: false,
    importHostFromReactWeb: true,
    targetEnv: "codegen",
    ...(req.body.i18nOpts?.keyScheme && {
      localization: {
        keyScheme: req.body.i18nOpts?.keyScheme ?? "content",
        tagPrefix: req.body.i18nOpts?.tagPrefix,
      },
    }),
    hostLessComponentsConfig: "package",
    wrapPagesWithGlobalContexts: req.body.wrapPagesWithGlobalContexts,
    useComponentSubstitutionApi: false,
    useGlobalVariantsSubstitutionApi: false,
    useCustomFunctionsStub: false,
  };

  const branchName = req.query.branch as string;

  const resolvedVersion =
    req.body.version === "latest" && req.query.branchName
      ? branchName === "main"
        ? "latest"
        : branchName
      : req.body.version;

  logger().info(`Performing cli codegen for ${project.id}`);
  const { output, checksums } = await withSpan("cli-codegen", async () =>
    req.workerpool.exec("codegen", [
      {
        scheme,
        connectionOptions: getSerializableConnectionOptions(),
        projectId: project.id,
        exportOpts: exportOpts,
        componentIdOrNames: req.body.componentIdOrNames,
        maybeVersionOrTag: resolvedVersion,
        existingChecksums: req.body.checksums,
        indirect: !!req.body.indirect,
      },
    ]),
  );

  const metadata = parseMetadata(req.body.metadata);

  req.analytics.track(
    "Codegen",
    {
      projectId: project.id,
      projectName: project.name,
      numComponents: output.components.length,
      ...exportOpts,
      ...metadata,
    },
    { sampleThreshold: 0.1 },
  );
  res.json({
    ...output,
    // convert the nameInIdToUuid from map to string array.
    components: output.components.map((bundle) => ({
      ...bundle,
      ...(bundle.scheme === "blackbox"
        ? { nameInIdToUuid: [...Object.entries(bundle.nameInIdToUuid)] }
        : undefined),
    })),
    checksums,
  });
}

export async function fmtCode(req: Request, res: Response) {
  res.json({
    formatted: await Prettier.format(req.body.code, {
      parser: req.body.parser,
      trailingComma: "es5",
    }),
  });
}

export async function getProjectSyncMetadata(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const projectId = req.params.projectId;
  const revision = req.body.revision;
  const projectSyncMetadata = await mgr.getProjectSyncMetadata(
    projectId,
    revision,
  );
  req.promLabels.projectId = projectId;
  res.json(projectSyncMetadata.data);
}

async function getLatestRevisionSynced(
  mgr: DbMgr,
  projectId: string,
): Promise<number> {
  // Revision number starts from 1
  return (await mgr.tryGetLatestRevisionSynced(projectId))?.revision || 0;
}

export async function getProjectMeta(req: Request, res: Response) {
  const projectId = req.params.projectId;
  const mgr = userDbMgr(req);
  await mgr.checkProjectPerms(projectId, "viewer", "View project meta");
  res.json(await makeProjectMeta(mgr, projectId));
}

async function makeProjectMeta(
  mgr: DbMgr,
  projectId: string,
): Promise<ApiProjectMeta> {
  const project = await mgr.getProjectById(projectId);
  const pkg = await mgr.getPkgByProjectId(projectId);
  const pkgVersion = pkg
    ? await mgr.getPkgVersion(pkg.id, undefined)
    : undefined;
  const allVersions = pkg ? await mgr.listPkgVersions(pkg.id) : [];
  const usersById = mkIdMap(
    await mgr.getUsersById(
      uniq(withoutNils(allVersions.map((v) => v.createdById))),
    ),
  );
  const branches = await mgr.listBranchesForProject(toOpaque(projectId));
  return {
    id: project.id,
    name: project.name,
    workspaceId: project.workspaceId,
    hostUrl: project.hostUrl,
    lastPublishedVersion: pkgVersion?.version,
    uiConfig: project.uiConfig,
    publishedVersions: allVersions.map((v) => ({
      version: v.version,
      description: v.description,
      createdAt: v.createdAt.toISOString(),
      createdBy: maybe(v.createdById, (x) => usersById.get(x)?.email),
      tags: v.tags,
    })),
    branches: branches.map((branch) =>
      pick(branch, ["id", "name", "hostUrl", "status"]),
    ),
  };
}

export async function updateProjectMeta(req: Request, res: Response) {
  const projectId = req.params.projectId;
  const mgr = userDbMgr(req);
  const metaFields = pick(
    req.body,
    "name",
    "hostUrl",
    "workspaceId",
    "uiConfig",
  );
  await mgr.updateProject({
    id: projectId,
    ...metaFields,
  });
  res.json(await makeProjectMeta(mgr, projectId));
}

export async function updateProjectData(req: Request, res: Response) {
  const projectId = req.params.projectId;

  const { commit } = await startTransaction(req, async () => {
    const dbMgr = userDbMgr(req);
    const suMgr = superDbMgr(req);

    const excludedProjectIds = req.devflags.writeApiExcludedProjectIds;

    if (excludedProjectIds.includes(projectId)) {
      throw new BadRequestError(
        "This project is blocked from making updates. Please contact support.",
      );
    }

    const data = req.body as UpdateProjectReq;
    const branchId = data.branchId
      ? toOpaque<string, "BranchId">(data.branchId)
      : undefined;

    const latestRev = await dbMgr.getLatestProjectRev(
      projectId,
      branchId
        ? {
            branchId,
          }
        : undefined,
    );

    const writeApiSizeLimit = req.devflags.writeApiSizeLimit;
    const oldBundleSize = getSerializedBundleSize(latestRev);
    const incomingSize = JSON.stringify(data).length;
    if (oldBundleSize + incomingSize > writeApiSizeLimit) {
      throw new BadRequestError(
        "Project data size exceeds the limit. Please contact support.",
      );
    }

    const oldBundle = await getMigratedBundle(latestRev);
    const bundler = new Bundler();
    // Need to use superuser because our API token set probably only has access to leaf project and not dependencies
    const site = ensureKnownSite(
      (await unbundleSite(bundler, oldBundle, suMgr, latestRev))
        .siteOrProjectDep,
    );

    const warnings: { message: string }[] = [];

    type ComponentSummary = {
      uuid: string;
      name: string;
      path: string | undefined;
    };
    const result: {
      newComponents: ComponentSummary[];
      regeneratedSecretApiToken?: string;
    } = {
      newComponents: [],
    };

    const upsertComponent = (
      compReq: NewComponentReq,
      allowUpdate: boolean,
    ) => {
      const tplMgr = new TplMgr({ site });

      // We match with existing component either by normalized name, path, or UUID.
      const existing = site.components.find(
        (c) =>
          toClassName(c.name) === maybe(compReq.name, toClassName) ||
          (compReq.path && c.pageMeta?.path === compReq.path) ||
          (compReq.byUuid && c.uuid === compReq.byUuid),
      );
      if (existing && !allowUpdate) {
        throw new BadRequestError(
          `Attempted to insert a new component called ${compReq.name} and path ${compReq.path} when an existing component with the same name or path already exists`,
        );
      }

      let component: Component;

      if (existing) {
        // Leave existing component alone; only update the tplTree.
        component = existing;
      } else {
        const name = tplMgr.getUniqueComponentName(compReq.name);
        const cloneFrom = compReq.cloneFrom;
        if (cloneFrom) {
          const srcComponent = strictFind(site.components, (c) =>
            "uuid" in cloneFrom
              ? c.uuid === cloneFrom.uuid
              : c.name === cloneFrom.name,
          );
          ({ component } = tplMgr.cloneComponent(srcComponent, name, true));
        } else {
          component = tplMgr.addComponent({
            type: compReq.path ? ComponentType.Page : ComponentType.Plain,
            name: name,
          });
        }
        if (compReq.path) {
          assert(isPageComponent(component), "Expected page component");

          tplMgr.changePagePath(component, compReq.path);

          const assignedPath = component.pageMeta.path;
          if (assignedPath !== compReq.path) {
            warnings.push({
              message: `Component ${component.name} was assigned path ${assignedPath} because the requested path ${compReq.path} was already used or invalid.`,
            });
          }
        }
      }

      // TODO: check for cyclic refs and other possible errors
      const maybeError = elementSchemaToTpl(site, component, compReq.body, {
        codeComponentsOnly: false,
      });

      if (maybeError.isErr()) {
        throw new BadRequestError(maybeError.error.message);
      }

      const { tpl, warnings: componentWarnings } = maybeError.value;
      componentWarnings.forEach((err) =>
        warnings.push({
          message:
            err.message + (err.description ? "\n" + err.description : ""),
        }),
      );

      component.tplTree = tpl;
      tplMgr.ensureSubtreeCorrectlyNamed(component, component.tplTree);

      if (!allowUpdate) {
        result.newComponents.push({
          uuid: component.uuid,
          name: component.name,
          path: component.pageMeta?.path,
        });
      }
    };

    if (data.newComponents && data.newComponents.length > 0) {
      const components = data.newComponents.map((c) => c.name).join(", ");
      logger().info(`Update project data: Creating components ${components}`);
      data.newComponents.forEach((c) => {
        upsertComponent(c, false);
      });
    }

    if (data.updateComponents && data.updateComponents.length > 0) {
      const components = data.updateComponents.map((c) => c.name).join(", ");
      logger().info(`Update project data: Updating components ${components}`);
      data.updateComponents.forEach((c) => {
        upsertComponent(c, true);
      });
    }

    if (data.tokens && data.tokens.length > 0) {
      const tokens = data.tokens.map((c) => c.name).join(", ");
      logger().info(`Update project data: Updating tokens ${tokens}`);
      addOrUpsertTokens(site, data.tokens);
    } else {
      logger().info(
        `Update project data: no tokens to update (body.tokens = ${data.tokens})`,
      );
    }

    if (data.regenerateSecretApiToken) {
      const project = await dbMgr.updateProject(
        {
          id: req.params.projectId,
        },
        true /* regenerateSecretApiToken */,
      );
      result.regeneratedSecretApiToken = project.secretApiToken ?? undefined;
    }

    const newBundle = bundler.bundle(site, latestRev.id, oldBundle.version);

    assert(
      isExpectedBundleVersion(newBundle, await getLastBundleVersion()),
      "Unexpected bundle version " + newBundle.version,
    );
    checkExistingReferences(newBundle);
    checkBundleFields(newBundle);
    checkRefsInBundle(newBundle);
    assertSiteInvariants(site);
    // Maybe also assert observable-model invariants?
    // assertObservabeModelInvariants(site, bundler, projectId);

    const project = await dbMgr.getProjectById(projectId);

    const rev = await dbMgr.saveProjectRev({
      projectId: projectId,
      data: JSON.stringify(newBundle),
      revisionNum: latestRev.revision + 1,
      branchId: branchId,
    });

    req.analytics.track("Update project", {
      projectId: projectId,
      projectName: project.name,
      revision: rev.revision,
    });

    await dbMgr.clearPartialRevisionsCacheForProject(projectId);

    return commitTransaction({ result, warnings, rev });
  });

  if (commit.warnings.length > 0) {
    logger().warn(
      `Update project data - Warnings ${JSON.stringify(
        commit.warnings,
        undefined,
        2,
      )}`,
    );
  }

  res.json(
    commit.warnings.length > 0
      ? { warnings: commit.warnings, result: commit.result }
      : { result: commit.result },
  );

  // Broadcast to the new project revision to all listeners
  await broadcastProjectsMessage({
    room: `projects/${projectId}`,
    type: "update",
    message: {
      projectId,
      rev: mkRevisionBroadcastData(commit.rev),
    },
  });
}

export async function listProjectVersionsWithoutData(
  req: Request,
  res: Response,
) {
  const mgr = userDbMgr(req);
  const projectId = req.params.projectId;
  const pkg = await mgr.getPkgByProjectId(projectId);
  if (!pkg) {
    throw new NotFoundError("Project has no published version");
  }
  const pkgVersions = await mgr.listPkgVersions(pkg?.id, {
    includeData: false,
  });
  res.json({ versions: pkgVersions });
}

let latestVersion: number | undefined = undefined;
export async function checkAndNofityHostlessVersion(dbMgr: DbMgr) {
  const currentVersion = await dbMgr.getHostlessVersion();
  if (latestVersion === undefined) {
    latestVersion = currentVersion.versionCount;
    return;
  }
  if (latestVersion !== currentVersion.versionCount) {
    latestVersion = currentVersion.versionCount;
    await broadcastProjectsMessage({
      room: null,
      type: "hostlessDataVersionUpdate",
      message: {
        hostlessDataVersion: currentVersion.versionCount,
      },
    });
  }
}
