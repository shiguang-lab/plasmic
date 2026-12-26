import type { Api } from "@/wab/client/api";
import { ENV } from "@/wab/client/env";
import { scriptExecAsync, yieldToMain } from "@/wab/client/script-exec";
import { assert, sortAs, withTimeout } from "@/wab/shared/common";
import { fstPartyHostLessComponents } from "@/wab/shared/core/hostless-components";
import { getStaticBaseUrl } from "@/wab/shared/urls";
import { memoize } from "lodash";
import memoizeOne from "memoize-one";
import { DEVFLAGS } from "@/wab/shared/devflags";
import { walkDependencyTree } from "@/wab/shared/core/project-deps";
import type { Site } from "@/wab/shared/model/classes";

const fetchCanvasRuntime = memoize((bundle: "client" | "antd6-runtime") => {
  const request = new AbortController();
  return withTimeout(
    fetch(
      `${getStaticBaseUrl()}/canvas-packages/build/${bundle}.${ENV.COMMITHASH}.js`,
      { signal: request.signal },
    ).then((res) => {
      if (!res.ok) {
        throw new Error(`Unable to load component library runtime: ${res.status}`);
      }
      return res.text();
    }),
    "Couldn't get canvasPkgs.",
    3 * 60 * 1000,
  ).catch((error) => {
    request.abort();
    fetchCanvasRuntime.cache.delete(bundle);
    throw error;
  });
});
const fetchReactWebBundle = memoizeOne(() =>
  fetch(
    `${getStaticBaseUrl()}/react-web-bundle/build/client.${ENV.COMMITHASH}.js`,
  ).then((res) => {
    if (!res.ok) {
      throw new Error(`Unable to load react-web runtime: ${res.status}`);
    }
    return res.text();
  }).catch((error) => {
    fetchReactWebBundle.clear();
    throw error;
  }),
);
const fetchLiveFrameClient = memoizeOne(() =>
  fetch(
    `${getStaticBaseUrl()}/live-frame/build/client.${ENV.COMMITHASH}.js`,
  ).then((res) => res.text()),
);

interface LibraryRelease {
  pkgId: string;
  version: string;
}

export function isManagedLibrary(pkg: string) {
  return (DEVFLAGS.hostLessComponents ?? []).some((entry) => entry.codeName === pkg && entry.hasCodeArtifacts);
}

type LibraryApi = Pick<Api, "getHostlessLibraryRelease" | "getHostlessLibraryCanvas">;

const fetchUnmanagedHostLessPkg = memoize(async (pkg: string, version: string) => {
  try {
    const response = await fetch(`${getStaticBaseUrl()}/canvas-packages/build/${pkg}${version}.${ENV.COMMITHASH}.js`);
    if (!response.ok) {
      throw new Error(`Unable to load component library ${pkg}: ${response.status}`);
    }
    return withLibraryRegistrations(pkg, await response.text());
  } catch (error) {
    fetchUnmanagedHostLessPkg.cache.delete(JSON.stringify([pkg, version]));
    throw error;
  }
}, (pkg, version) => JSON.stringify([pkg, version]));

async function fetchHostLessPkg(api: LibraryApi, pkg: string, version: string, release?: LibraryRelease) {
  if (!isManagedLibrary(pkg)) { return fetchUnmanagedHostLessPkg(pkg, version); }
  assert(release?.pkgId && release.version, `Missing exact component library release for ${pkg}`);
  // The Studio frame owns account fencing, deduplication and persistent caching.
  return withLibraryRegistrations(pkg, await api.getHostlessLibraryCanvas(pkg, release));
}

export function getCanvasPkgs() {
  return fetchCanvasRuntime("client");
}

const canvasRuntimeLoads = new WeakMap<Document, Promise<void>>();

/** A frame navigation owns a new runtime, even when its WindowProxy is reused. */
export function ensureCanvasRuntime(win: Window): Promise<void> {
  const doc = win.document;
  const pending = canvasRuntimeLoads.get(doc);
  if (pending) {
    return pending;
  }
  const target = win as Window & {
    __Sub?: { Antd6?: unknown };
    __CanvasPkgs?: { Antd6?: unknown };
  };
  if (target.__CanvasPkgs?.Antd6) {
    return Promise.resolve();
  }
  // Defer the work so the task is stored before fetch or script execution starts.
  const task = Promise.resolve().then(async () => {
    const [source, nativeSource] = await Promise.all([
      target.__CanvasPkgs ? undefined : getCanvasPkgs(),
      target.__Sub?.Antd6 || target.__CanvasPkgs?.Antd6
        ? undefined
        : fetchCanvasRuntime("antd6-runtime"),
    ]);
    assert(win.document === doc, "Canvas runtime target navigated while loading");
    try {
      if (!target.__CanvasPkgs) {
        assert(source, "Missing canvas runtime source");
        await scriptExecAsync(win, source);
        assert(win.document === doc, "Canvas runtime target navigated while loading");
      }
      assert(target.__CanvasPkgs, "Canvas runtime did not initialize");
      if (!target.__CanvasPkgs.Antd6 && nativeSource) {
        await yieldToMain();
        assert(win.document === doc, "Canvas runtime target navigated while loading");
        await scriptExecAsync(win, nativeSource);
        assert(win.document === doc, "Canvas runtime target navigated while loading");
      }
      assert(target.__CanvasPkgs.Antd6, "Native component runtime did not initialize");
    } catch (error) {
      delete target.__CanvasPkgs;
      throw error;
    }
  }).finally(() => {
    // Both base and native runtimes must be ready; failures remain retryable.
    canvasRuntimeLoads.delete(doc);
  });
  canvasRuntimeLoads.set(doc, task);
  return task;
}

export function getReactWebBundle() {
  return fetchReactWebBundle();
}

/** Fetch source only; each canvas still initializes its own runtime. */
export function prefetchCanvasResources() {
  void getCanvasPkgs().catch(() => undefined);
  void getReactWebBundle().catch(() => undefined);
}

export function getLiveFrameClientJs() {
  return fetchLiveFrameClient();
}

function needsCanvasRuntime(pkg: string) {
  return ["antd", "antd5", "antd6", "overseas", "react-ui"].includes(pkg) ||
    (DEVFLAGS.hostLessComponents ?? []).some((entry) => entry.codeName === pkg && entry.hasCodeArtifacts);
}

// Each destination window owns its registrations. Replacing one library must
// remove its previous definitions (including removed components) without
// discarding the other libraries or app-host registrations in that window.
function withLibraryRegistrations(pkg: string, source: string) {
  return `(function(){
    var keys = ["__PlasmicComponentRegistry", "__PlasmicContextRegistry", "__PlasmicFunctionsRegistry", "__PlasmicTokenRegistry", "__PlasmicTraitRegistry", "__PlasmicLibraryRegistry"];
    var owned = window.__PlasmicHostlessRegistrations || (window.__PlasmicHostlessRegistrations = {});
    var previous = owned[${JSON.stringify(pkg)}] || {};
    var before = {};
    keys.forEach(function(key){
      before[key] = (window[key] || []).slice();
      var previousEntries = new Set(previous[key] || []);
      window[key] = before[key].filter(function(entry){ return !previousEntries.has(entry); });
    });
    try {
      (function(){ ${source}\n })();
      var current = {};
      keys.forEach(function(key){
        var originalEntries = new Set(before[key]);
        current[key] = (window[key] || []).filter(function(entry){ return !originalEntries.has(entry); });
      });
      owned[${JSON.stringify(pkg)}] = current;
    } catch (error) {
      keys.forEach(function(key){ window[key] = before[key]; });
      throw error;
    }
  })();`;
}

export async function getHostLessPkg(win: Window, api: LibraryApi, pkg: string, version: string, release?: LibraryRelease) {
  const doc = win.document;
  const [source] = await Promise.all([
    (async () => fetchHostLessPkg(api, pkg, version, release ?? (isManagedLibrary(pkg) ? await api.getHostlessLibraryRelease(pkg) : undefined)))(),
    needsCanvasRuntime(pkg) ? ensureCanvasRuntime(win) : undefined,
  ]);
  assert(win.document === doc, "Component library target navigated while loading");
  return source;
}

export function getHostLessPkgIdentity(pkg: string, site: Site) {
  const release = getDependencyRelease(pkg, site);
  return release ? `${pkg}@${release.pkgId}:${release.version}` : pkg;
}

function getDependencyRelease(pkg: string, site: Site): LibraryRelease | undefined {
  if (!isManagedLibrary(pkg) || site.hostLessPackageInfo?.name === pkg) {
    return undefined;
  }
  const dep = walkDependencyTree(site, "all").find((d) => d.site.hostLessPackageInfo?.name === pkg);
  assert(dep?.pkgId && dep.version, `Missing exact component library dependency for ${pkg}`);
  return { pkgId: dep.pkgId, version: dep.version };
}

export async function getSortedHostLessPkgs(
  win: Window,
  api: LibraryApi,
  pkgs: string[],
  version: string,
  site?: Site,
) {
  const doc = win.document;
  const requests = await Promise.all(pkgs.map(async (name) => {
    const dependency = site ? getDependencyRelease(name, site) : undefined;
    const identity = site ? getHostLessPkgIdentity(name, site) : undefined;
    const release = dependency ?? (isManagedLibrary(name) ? await api.getHostlessLibraryRelease(name) : undefined);
    return Object.freeze({ name, identity: identity ?? (release ? `${name}@${release.pkgId}:${release.version}` : name), release });
  }));
  assert(win.document === doc, "Component library target navigated while loading");
  return loadHostLessPackages(win, api, requests, version);
}

export interface HostLessPackageRequest {
  readonly name: string;
  readonly identity: string;
  readonly release?: Readonly<LibraryRelease>;
  readonly authoring?: boolean;
}

/** Loads a captured package request without consulting the mutable Studio model. */
export async function loadHostLessPackages(
  win: Window,
  api: LibraryApi,
  requests: readonly HostLessPackageRequest[],
  version: string,
) {
  const doc = win.document;
  const sorted = sortAs([...requests], fstPartyHostLessComponents, (request) => request.name);
  const [modules] = await Promise.all([
    Promise.all(
    sorted.map(async (request) => {
      const release = request.release ?? (isManagedLibrary(request.name) ? await api.getHostlessLibraryRelease(request.name) : undefined);
      return [request.identity, await fetchHostLessPkg(api, request.name, version, release)];
    }),
    ),
    sorted.some((request) => needsCanvasRuntime(request.name))
      ? ensureCanvasRuntime(win)
      : undefined,
  ]);
  assert(win.document === doc, "Component library target navigated while loading");
  // Only registration sources reach scriptExec; the runtime is already ready.
  return modules;
}

// Versioning based on bundling made on platform/canvas-packages/esbuild.js
export function getVersionForCanvasPackages(window: Window | null) {
  if (!!(window as any)?.__Sub?.jsxRuntime) {
    return "-v2";
  }

  return "";
}
