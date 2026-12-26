import {
  sendJsonWithOptionalBrotli,
  sendRawJsonWithOptionalBrotli,
} from "@/wab/server/routes/brotli-json";
import { getMigratedBundle } from "@/wab/server/db/BundleMigrator";
import { loadDepPackages } from "@/wab/server/db/DbBundleLoader";
import { ForbiddenError } from "@/wab/server/db/DbMgr";
import { getPublishedTemplateVersion } from "@/wab/server/db/published-template";
import { DependencyModelResource } from "@/wab/server/entities/CustomEntities";
import { PkgVersion } from "@/wab/server/entities/Entities";
import { getUser, superDbMgr, userDbMgr, withNext } from "@/wab/server/routes/util";
import { NotFoundError } from "@/wab/shared/ApiErrors/errors";
import { ensure } from "@/wab/shared/common";
import { createHash, randomUUID } from "crypto";
import type { NextFunction, Request, Response } from "express-serve-static-core";

/** Replace dependency bodies with immutable resource identities, never client cache hints. */
export async function dependencyModelResources<T extends { pkg?: unknown; depPkgs?: unknown[]; [key: string]: unknown }>(req: Request, payload: T) {
  const packages = [...(payload.pkg ? [payload.pkg] : []), ...(payload.depPkgs ?? [])];
  const entries = new Map<string, { pkg: any; digest: string; model: string; raw: boolean }>();
  for (const value of packages as any[]) {
    if (!value?.model) { continue; }
    // An existing immutable resource can identify these exact serialized bytes.
    // Normalize metadata without parsing the multi-MB model a second time.
    const raw = value instanceof PkgVersion && typeof value.model === "string";
    const pkg = raw ? value.toJSON.call({ ...value, model: null }) : typeof value.toJSON === "function" ? value.toJSON() : { ...value };
    const model = raw ? value.model : JSON.stringify(typeof pkg.model === "string" ? JSON.parse(pkg.model) : pkg.model);
    const digest = createHash("sha256").update(model).digest("hex");
    entries.set(pkg.id, { pkg, digest, model, raw });
  }
  if (!entries.size) { return payload; }
  // Cache artifacts must be committed before their URLs are sent to clients;
  // the surrounding project-read transaction may still be open at that point.
  const repository = req.noTxMgr.getRepository(DependencyModelResource);
  const existing = await repository.find({
    select: ["id", "pkgVersionId", "digest"],
    where: [...entries.values()].map(({ pkg, digest }) => ({ pkgVersionId: pkg.id, digest })),
  });
  const resources = new Map(existing.map(value => [value.pkgVersionId, value.id]));
  // Misses still use the original canonical representation, including legacy
  // whitespace/escapes. Migration changes must produce their own resource ID.
  const canonicalMisses: { pkgVersionId: string; digest: string }[] = [];
  for (const [id, entry] of entries) {
    if (!entry.raw || resources.has(id)) { continue; }
    const model = JSON.stringify(JSON.parse(entry.model));
    if (model !== entry.model) {
      entry.model = model;
      entry.digest = createHash("sha256").update(model).digest("hex");
      canonicalMisses.push({ pkgVersionId: id, digest: entry.digest });
    }
  }
  if (canonicalMisses.length) {
    const canonical = await repository.find({ select: ["id", "pkgVersionId", "digest"], where: canonicalMisses });
    canonical.forEach(value => resources.set(value.pkgVersionId, value.id));
  }
  // Stable ordering also protects concurrent first reads of overlapping libraries.
  for (const [id, { pkg, digest, model }] of [...entries].sort(([a], [b]) => a.localeCompare(b))) {
    if (resources.has(id)) { continue; }
    await repository.createQueryBuilder().insert().values({
      id: randomUUID(), pkgVersionId: id, pkgId: ensure(pkg.pkgId, "Missing dependency package identity"), digest, model,
    }).orIgnore().execute();
    resources.set(id, ensure(await repository.findOne({ pkgVersionId: id, digest }, { select: ["id"] }), "Missing dependency model resource").id);
  }
  const reference = (value: any) => {
    const entry = entries.get(value?.id);
    if (!entry) { return value; }
    const { model: _model, ...meta } = entry.pkg;
    return { ...meta, modelResourceId: ensure(resources.get(entry.pkg.id), "Missing model resource identity") };
  };
  return { ...payload, ...(payload.pkg ? { pkg: reference(payload.pkg) } : {}), ...(payload.depPkgs ? { depPkgs: payload.depPkgs.map(reference) } : {}) };
}

/** Finish the read transaction before materializing/sending immutable resource URLs. */
export function withDependencyModelResources(handler: (req: Request, res: Response, next: NextFunction) => Promise<void> | void) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const json = res.json;
    const end = res.end;
    let finish: (() => void) | undefined;
    let pending: { payload: Parameters<typeof dependencyModelResources>[1] } | undefined;
    let failure: { error: unknown } | undefined;
    res.json = payload => { pending = { payload }; return res; };
    res.end = (...args: unknown[]) => {
      finish = () => { Reflect.apply(end, res, args); };
      return res;
    };
    try {
      await withNext(handler)(req, res, error => { failure = { error }; });
    } finally {
      res.json = json;
      res.end = end;
    }
    if (failure) { next(failure.error); return; }
    try {
      if (!pending) { finish?.(); return; } // Send bodyless 304 only after commit.
      const payload = await dependencyModelResources(req, pending.payload);
      pending = undefined;
      res.setHeader("Cache-Control", "private, no-store");
      await sendJsonWithOptionalBrotli(req, res, payload, (body) => json.call(res, body));
    } catch (error) { next(error); }
  };
}

/** Exact immutable resource GET: authentication is checked, no negotiation/cropping. */
export async function getDependencyModelResource(req: Request, res: Response) {
  const mgr = userDbMgr(req);
  const repository = mgr.getEntMgr().getRepository(DependencyModelResource);
  const resource = await repository.findOne(req.params.resourceId, { select: ["id", "pkgId", "pkgVersionId", "digest"] });
  if (!resource) { throw new NotFoundError("Dependency model resource not found"); }
  try {
    await mgr.getPkgById(resource.pkgId);
  } catch (error) {
    if (!(error instanceof ForbiddenError)) {
      throw error;
    }
    const templateId = req.headers["x-plasmic-published-template"];
    if (typeof templateId !== "string") {
      throw error;
    }
    getUser(req);
    // A template reader can fetch the same bytes that the current publication exposes.
    const sudo = superDbMgr(req);
    const { version } = await getPublishedTemplateVersion(sudo, templateId);
    const deps = await loadDepPackages(sudo, await getMigratedBundle(version));
    const dep = deps.find(pkg => pkg.id === resource.pkgVersionId);
    if (!dep) {
      throw error;
    }
    const canonical = JSON.stringify(JSON.parse(dep.model));
    if (createHash("sha256").update(canonical).digest("hex") !== resource.digest) {
      throw error;
    }
  }
  const body = ensure(await repository.findOne(resource.id, { select: ["model"] }), "Dependency model resource disappeared").model;
  res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  res.setHeader("X-Plasmic-Model-Resource", JSON.stringify({ id: resource.id, digest: resource.digest }));
  res.setHeader("X-Content-Type-Options", "nosniff");
  await sendRawJsonWithOptionalBrotli(req, res, body);
}
