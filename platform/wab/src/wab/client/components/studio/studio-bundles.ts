import type { Api } from "@/wab/client/api";
import { ENV } from "@/wab/client/env";
import { scriptExecAsync, scriptExecUrl, yieldToMain } from "@/wab/client/script-exec";
import { assert, sortAs, withTimeout } from "@/wab/shared/common";
import { fstPartyHostLessComponents } from "@/wab/shared/core/hostless-components";
import { getStaticBaseUrl } from "@/wab/shared/urls";
import { memoize } from "lodash";
import memoizeOne from "memoize-one";
import { DEVFLAGS } from "@/wab/shared/devflags";
import { walkDependencyTree } from "@/wab/shared/core/project-deps";
import type { Site } from "@/wab/shared/model/classes";

export function getCanvasRuntimeUrl(bundle: "client" | "antd6-runtime") {
  return `${getStaticBaseUrl()}/canvas-packages/build/${bundle}.${ENV.COMMITHASH}.js`;
}

export function getReactWebBundleUrl() {
  return `${getStaticBaseUrl()}/react-web-bundle/build/client.${ENV.COMMITHASH}.js`;
}

export function getLiveFrameClientJsUrl() {
  return `${getStaticBaseUrl()}/live-frame/build/client.${ENV.COMMITHASH}.js`;
}

export function getUnmanagedHostLessPkgUrl(pkg: string, version: string) {
  return `${getStaticBaseUrl()}/canvas-packages/build/${pkg}${version}.${ENV.COMMITHASH}.js`;
}

export function getAntdIconsDataUrl() {
  return `${getStaticBaseUrl()}/canvas-packages/build/antd-icons-data.${ENV.COMMITHASH}.json`;
}

export function getMaterialUiIconsDataUrl() {
  return `${getStaticBaseUrl()}/canvas-packages/build/material-ui-icons-data.${ENV.COMMITHASH}.json`;
}

type AntdIconsDataMap = Record<
  string,
  readonly [string, "outlined" | "filled" | "twotone", Record<string, unknown>]
>;

type MaterialUiIconsDataMap = Record<string, unknown>;

const fetchAntdIconsData = memoize((url: string) =>
  fetch(url)
    .then((res) => {
      if (!res.ok) {
        throw new Error(`Unable to load antd-icons data: ${res.status}`);
      }
      return res.json() as Promise<AntdIconsDataMap>;
    })
    .catch((error) => {
      fetchAntdIconsData.cache.delete(url);
      throw error;
    }),
);

const fetchMaterialUiIconsData = memoize((url: string) =>
  fetch(url)
    .then((res) => {
      if (!res.ok) {
        throw new Error(`Unable to load material-ui icons data: ${res.status}`);
      }
      return res.json() as Promise<MaterialUiIconsDataMap>;
    })
    .catch((error) => {
      fetchMaterialUiIconsData.cache.delete(url);
      throw error;
    }),
);

const fetchCanvasRuntime = memoize((bundle: "client" | "antd6-runtime") => {
  const request = new AbortController();
  return withTimeout(
    fetch(
      getCanvasRuntimeUrl(bundle),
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
    getReactWebBundleUrl(),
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
  fetch(getLiveFrameClientJsUrl()).then((res) => {
    if (!res.ok) {
      throw new Error(`Unable to load live frame runtime: ${res.status}`);
    }
    return res.text();
  }).catch((error) => {
    fetchLiveFrameClient.clear();
    throw error;
  }),
);

interface LibraryRelease {
  pkgId: string;
  version: string;
}

export function isManagedLibrary(pkg: string) {
  return (DEVFLAGS.hostLessComponents ?? []).some((entry) => entry.codeName === pkg && entry.hasCodeArtifacts);
}

type LibraryApi = Pick<Api, "getHostlessLibraryRelease" | "getHostlessLibraryCanvas">;

const SLIM_CANVAS_PACKAGES = new Set(["antd6"]);

async function fetchRawUnmanagedHostLessPkg(url: string, pkg: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Unable to load component library ${pkg}: ${response.status}`);
  }
  return response.text();
}

const fetchUnmanagedHostLessPkg = memoize(
  async (pkg: string, version: string, canvasSlim = false) => {
    const bundleName =
      canvasSlim && SLIM_CANVAS_PACKAGES.has(pkg) ? `${pkg}-canvas` : pkg;
    const url = getUnmanagedHostLessPkgUrl(bundleName, version);
    try {
      const rawSource = await fetchRawUnmanagedHostLessPkg(url, pkg);
      return withLibraryRegistrations(pkg, rawSource);
    } catch (error) {
      fetchUnmanagedHostLessPkg.cache.delete(JSON.stringify([pkg, version, canvasSlim]));
      if (bundleName !== pkg) {
        return fetchUnmanagedHostLessPkg(pkg, version, false);
      }
      throw error;
    }
  },
  (pkg, version, canvasSlim = false) => JSON.stringify([pkg, version, canvasSlim]),
);

/**
 * Lightweight load descriptor for hostless packages. Unmanaged static packages
 * point straight at their immutable versioned URL so canvas/preview frames
 * skip a redundant `fetch()` and avoid permanently retaining multi-MB script
 * strings in the Studio JS heap.
 */
export type HostLessPackageTarget =
  | {
      readonly kind: "url";
      readonly pkg: string;
      readonly url: string;
      readonly fallback: () => Promise<string>;
      readonly alternate?: {
        readonly url: string;
        readonly fallback: () => Promise<string>;
      };
    }
  | {
      readonly kind: "antd-icons";
      readonly pkg: "antd-icons";
      readonly runtimeUrl: string;
      readonly runtimeFallback: () => Promise<string>;
      readonly iconNames?: readonly string[];
    }
  | {
      readonly kind: "material-ui";
      readonly pkg: "material-ui";
      readonly runtimeUrl: string;
      readonly runtimeFallback: () => Promise<string>;
      readonly iconNames?: readonly string[];
    }
  | {
      readonly kind: "source";
      readonly code: string;
    };

function buildUnmanagedTarget(
  pkg: string,
  version: string,
  canvasSlim = false,
  iconNames?: readonly string[],
  authoring = false,
): HostLessPackageTarget {
  if (pkg === "antd-icons") {
    const runtimeUrl = getUnmanagedHostLessPkgUrl("antd-icons-canvas", version);
    return {
      kind: "antd-icons",
      pkg: "antd-icons",
      runtimeUrl,
      runtimeFallback: () => fetchRawUnmanagedHostLessPkg(runtimeUrl, "antd-icons-canvas"),
      ...(iconNames !== undefined && !authoring ? { iconNames } : {}),
    };
  }
  if (pkg === "material-ui") {
    const runtimeUrl = getUnmanagedHostLessPkgUrl("material-ui-canvas", version);
    return {
      kind: "material-ui",
      pkg: "material-ui",
      runtimeUrl,
      runtimeFallback: () => fetchRawUnmanagedHostLessPkg(runtimeUrl, "material-ui-canvas"),
      ...(iconNames !== undefined && !authoring ? { iconNames } : {}),
    };
  }
  const useSlim = canvasSlim && SLIM_CANVAS_PACKAGES.has(pkg);
  const primaryBundle = useSlim ? `${pkg}-canvas` : pkg;
  const primaryUrl = getUnmanagedHostLessPkgUrl(primaryBundle, version);
  const primary = {
    url: primaryUrl,
    fallback: () => fetchRawUnmanagedHostLessPkg(primaryUrl, pkg),
  };
  if (!useSlim) {
    return { kind: "url", pkg, ...primary };
  }
  const fullUrl = getUnmanagedHostLessPkgUrl(pkg, version);
  return {
    kind: "url",
    pkg,
    ...primary,
    alternate: {
      url: fullUrl,
      fallback: () => fetchRawUnmanagedHostLessPkg(fullUrl, pkg),
    },
  };
}

async function fetchHostLessPkg(
  api: LibraryApi,
  pkg: string,
  version: string,
  release?: LibraryRelease,
  canvasSlim = false,
) {
  if (!isManagedLibrary(pkg)) {
    return fetchUnmanagedHostLessPkg(pkg, version, canvasSlim);
  }
  assert(release?.pkgId && release.version, `Missing exact component library release for ${pkg}`);
  // The Studio frame owns account fencing, deduplication and persistent caching.
  return withLibraryRegistrations(pkg, await api.getHostlessLibraryCanvas(pkg, release));
}

export function getCanvasPkgs() {
  return fetchCanvasRuntime("client");
}

const canvasBaseRuntimeLoads = new WeakMap<Document, Promise<void>>();
const canvasRuntimeLoads = new WeakMap<Document, Promise<void>>();

/**
 * Initializes only the base canvas package runtime (`window.__CanvasPkgs`)
 * without fetching or executing `antd6-runtime.js`. Used for lightweight
 * artboards that do not reference Ant Design; if they later add one,
 * `ensureCanvasRuntime()` upgrades the same Document in place.
 */
export function ensureCanvasBaseRuntime(win: Window): Promise<void> {
  const doc = win.document;
  const pendingFull = canvasRuntimeLoads.get(doc);
  if (pendingFull) {
    return pendingFull;
  }
  const pendingBase = canvasBaseRuntimeLoads.get(doc);
  if (pendingBase) {
    return pendingBase;
  }
  const target = win as Window & {
    __CanvasPkgs?: { Antd6?: unknown };
  };
  if (target.__CanvasPkgs) {
    return Promise.resolve();
  }
  const task = Promise.resolve()
    .then(async () => {
      const source = await getCanvasPkgs();
      assert(win.document === doc, "Canvas runtime target navigated while loading");
      try {
        if (!target.__CanvasPkgs) {
          await scriptExecUrl(
            win,
            getCanvasRuntimeUrl("client"),
            async () => source,
          );
          assert(win.document === doc, "Canvas runtime target navigated while loading");
        }
        assert(target.__CanvasPkgs, "Canvas runtime did not initialize");
      } catch (error) {
        delete target.__CanvasPkgs;
        throw error;
      }
    })
    .finally(() => {
      canvasBaseRuntimeLoads.delete(doc);
    });
  canvasBaseRuntimeLoads.set(doc, task);
  return task;
}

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
    const pendingBase = canvasBaseRuntimeLoads.get(doc);
    if (pendingBase) {
      await pendingBase.catch(() => undefined);
      assert(win.document === doc, "Canvas runtime target navigated while loading");
    }
    const initializedBaseHere = !target.__CanvasPkgs;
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
        await scriptExecUrl(
          win,
          getCanvasRuntimeUrl("client"),
          async () => source,
        );
        assert(win.document === doc, "Canvas runtime target navigated while loading");
      }
      assert(target.__CanvasPkgs, "Canvas runtime did not initialize");
      if (!target.__CanvasPkgs.Antd6 && nativeSource) {
        await yieldToMain();
        assert(win.document === doc, "Canvas runtime target navigated while loading");
        await scriptExecUrl(
          win,
          getCanvasRuntimeUrl("antd6-runtime"),
          async () => nativeSource,
        );
        assert(win.document === doc, "Canvas runtime target navigated while loading");
      }
      assert(target.__CanvasPkgs.Antd6, "Native component runtime did not initialize");
    } catch (error) {
      if (initializedBaseHere) {
        delete target.__CanvasPkgs;
      }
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

export function needsCanvasRuntime(pkg: string) {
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

async function buildHostLessPackageRequests(
  win: Window,
  api: LibraryApi,
  pkgs: string[],
  site?: Site,
  opts?: {
    canvasSlim?: boolean;
    slimPackages?: readonly string[];
    iconNamesByPackage?: Readonly<Record<string, readonly string[] | undefined>>;
  },
) {
  const doc = win.document;
  const slimAntd6 = !!opts?.canvasSlim;
  const slimSet = opts?.slimPackages ? new Set(opts.slimPackages) : undefined;
  const requests = await Promise.all(pkgs.map(async (name) => {
    const dependency = site ? getDependencyRelease(name, site) : undefined;
    const identity = site ? getHostLessPkgIdentity(name, site) : undefined;
    const authoring = site?.hostLessPackageInfo?.name === name ? true : undefined;
    const release = dependency ?? (isManagedLibrary(name) ? await api.getHostlessLibraryRelease(name) : undefined);
    const canvasSlim =
      (slimSet ? slimSet.has(name) : slimAntd6 && name === "antd6")
        ? true
        : undefined;
    const iconNames =
      !authoring && !release ? opts?.iconNamesByPackage?.[name] : undefined;
    return Object.freeze({
      name,
      identity: identity ?? (release ? `${name}@${release.pkgId}:${release.version}` : name),
      release,
      ...(authoring ? { authoring } : {}),
      ...(canvasSlim ? { canvasSlim } : {}),
      ...(iconNames !== undefined ? { iconNames } : {}),
    });
  }));
  assert(win.document === doc, "Component library target navigated while loading");
  return requests;
}

export async function getSortedHostLessPkgs(
  win: Window,
  api: LibraryApi,
  pkgs: string[],
  version: string,
  site?: Site,
  opts?: { canvasSlim?: boolean; slimPackages?: readonly string[] },
) {
  const requests = await buildHostLessPackageRequests(win, api, pkgs, site, opts);
  return loadHostLessPackages(win, api, requests, version);
}

/**
 * Like `getSortedHostLessPkgs`, but returns URL descriptors for unmanaged
 * static packages instead of pre-fetching and retaining their JS source strings.
 */
export async function getSortedHostLessPkgTargets(
  win: Window,
  api: LibraryApi,
  pkgs: string[],
  version: string,
  site?: Site,
  opts?: {
    canvasSlim?: boolean;
    slimPackages?: readonly string[];
    iconNamesByPackage?: Readonly<Record<string, readonly string[] | undefined>>;
  },
) {
  const requests = await buildHostLessPackageRequests(win, api, pkgs, site, opts);
  return loadHostLessPackageTargets(win, api, requests, version);
}

export interface HostLessPackageRequest {
  readonly name: string;
  readonly identity: string;
  readonly release?: Readonly<LibraryRelease>;
  readonly authoring?: boolean;
  readonly canvasSlim?: boolean;
  /** When set for `antd-icons`, register only these official icon export names. */
  readonly iconNames?: readonly string[];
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
      return [request.identity, await fetchHostLessPkg(api, request.name, version, release, request.canvasSlim)];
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

/**
 * Loads captured package requests as lightweight execution targets. Unmanaged
 * packages never trigger a `fetch()` or retain their source in Studio memory
 * unless `<script src>` fails and falls back.
 */
export async function loadHostLessPackageTargets(
  win: Window,
  api: LibraryApi,
  requests: readonly HostLessPackageRequest[],
  version: string,
): Promise<Array<[string, HostLessPackageTarget]>> {
  const doc = win.document;
  const sorted = sortAs([...requests], fstPartyHostLessComponents, (request) => request.name);
  const [targets] = await Promise.all([
    Promise.all(
      sorted.map(async (request): Promise<[string, HostLessPackageTarget]> => {
        if (!isManagedLibrary(request.name)) {
          return [
            request.identity,
            buildUnmanagedTarget(
              request.name,
              version,
              request.canvasSlim,
              request.iconNames,
              request.authoring,
            ),
          ];
        }
        const release = request.release ?? await api.getHostlessLibraryRelease(request.name);
        const code = await fetchHostLessPkg(api, request.name, version, release, request.canvasSlim);
        return [request.identity, { kind: "source", code }];
      }),
    ),
    sorted.some((request) => needsCanvasRuntime(request.name))
      ? ensureCanvasRuntime(win)
      : undefined,
  ]);
  assert(win.document === doc, "Component library target navigated while loading");
  return targets;
}

// Versioning based on bundling made on platform/canvas-packages/esbuild.js.
// Browser builds only emit -v2 bundles reusing __Sub.jsxRuntime.
export function getVersionForCanvasPackages(_window: Window | null) {
  return "-v2";
}

const cachedLibraryScriptUrls = new Map<
  string,
  { code: string; urlPromise: Promise<string | null> }
>();

const LIBRARY_REGISTRY_KEYS = [
  "__PlasmicComponentRegistry",
  "__PlasmicContextRegistry",
  "__PlasmicFunctionsRegistry",
  "__PlasmicTokenRegistry",
  "__PlasmicTraitRegistry",
  "__PlasmicLibraryRegistry",
] as const;

type LibraryRegistrySnapshot = Record<string, unknown[]>;

const libraryRegistrationLocks = new WeakMap<Document, Promise<void>>();

function beginLibraryRegistration(win: Window, pkg: string): LibraryRegistrySnapshot {
  const target = win as unknown as Record<string, any>;
  const owned: Record<string, LibraryRegistrySnapshot> =
    target.__PlasmicHostlessRegistrations || (target.__PlasmicHostlessRegistrations = {});
  const previous = owned[pkg] || {};
  const before: LibraryRegistrySnapshot = {};
  for (const key of LIBRARY_REGISTRY_KEYS) {
    const entries = (target[key] || []).slice();
    before[key] = entries;
    const previousEntries = new Set(previous[key] || []);
    target[key] = entries.filter((entry: unknown) => !previousEntries.has(entry));
  }
  return before;
}

function commitLibraryRegistration(win: Window, pkg: string, before: LibraryRegistrySnapshot) {
  const target = win as unknown as Record<string, any>;
  const owned: Record<string, LibraryRegistrySnapshot> =
    target.__PlasmicHostlessRegistrations || (target.__PlasmicHostlessRegistrations = {});
  const current: LibraryRegistrySnapshot = {};
  for (const key of LIBRARY_REGISTRY_KEYS) {
    const originalEntries = new Set(before[key]);
    current[key] = (target[key] || []).filter((entry: unknown) => !originalEntries.has(entry));
  }
  owned[pkg] = current;
}

function rollbackLibraryRegistration(win: Window, before: LibraryRegistrySnapshot) {
  const target = win as unknown as Record<string, any>;
  for (const key of LIBRARY_REGISTRY_KEYS) {
    target[key] = before[key];
  }
}

async function execLibraryScriptUrlWithRegistrations(
  win: Window,
  pkg: string,
  url: string,
  loadFallback: () => Promise<string>,
  alternate?: { readonly url: string; readonly fallback: () => Promise<string> },
): Promise<void> {
  const doc = win.document;
  const previous = libraryRegistrationLocks.get(doc) ?? Promise.resolve();
  const task = previous.catch(() => undefined).then(async () => {
    const before = beginLibraryRegistration(win, pkg);
    try {
      await scriptExecUrl(win, url, async () => {
        try {
          return await loadFallback();
        } catch (error) {
          if (alternate) {
            return alternate.fallback();
          }
          throw error;
        }
      });
      assert(win.document === doc, "Component library target navigated while loading");
      commitLibraryRegistration(win, pkg, before);
    } catch (error) {
      if (win.document === doc) {
        rollbackLibraryRegistration(win, before);
      }
      throw error;
    }
  });
  libraryRegistrationLocks.set(doc, task);
  try {
    await task;
  } finally {
    if (libraryRegistrationLocks.get(doc) === task) {
      libraryRegistrationLocks.delete(doc);
    }
  }
}

interface AntdIconsCanvasRuntime {
  register(defs: AntdIconsDataMap): number;
  has(exportName: string): boolean;
  getRegisteredNames(): string[];
}

async function execAntdIconsTarget(
  win: Window,
  target: Extract<HostLessPackageTarget, { kind: "antd-icons" }>,
): Promise<void> {
  if (target.iconNames && target.iconNames.length === 0) {
    return;
  }
  const winRecord = win as unknown as Record<string, any>;
  if (winRecord.__PlasmicAntdIconsFull) {
    return;
  }
  const doc = win.document;
  const previous = libraryRegistrationLocks.get(doc) ?? Promise.resolve();
  const task = previous.catch(() => undefined).then(async () => {
    if (winRecord.__PlasmicAntdIconsFull) {
      return;
    }
    const runtimeReady = winRecord.__PlasmicAntdIconsCanvas
      ? Promise.resolve()
      : scriptExecUrl(win, target.runtimeUrl, target.runtimeFallback);
    const [data] = await Promise.all([
      fetchAntdIconsData(getAntdIconsDataUrl()),
      runtimeReady,
    ]);
    assert(win.document === doc, "Component library target navigated while loading");
    const runtime = winRecord.__PlasmicAntdIconsCanvas as AntdIconsCanvasRuntime | undefined;
    if (!runtime) {
      throw new Error("Missing antd-icons canvas runtime");
    }
    const names = target.iconNames ?? Object.keys(data);
    const subset: AntdIconsDataMap = {};
    for (const name of names) {
      if (!runtime.has(name)) {
        const def = data[name];
        if (!def) {
          throw new Error(`Unknown Ant Design icon: ${name}`);
        }
        subset[name] = def;
      }
    }
    if (Object.keys(subset).length > 0) {
      const registry: unknown[] | undefined = winRecord.__PlasmicComponentRegistry;
      const beforeLen = Array.isArray(registry) ? registry.length : 0;
      try {
        runtime.register(subset);
      } catch (error) {
        if (Array.isArray(registry)) {
          registry.length = beforeLen;
        }
        throw error;
      }
      if (Array.isArray(registry) && registry.length > beforeLen) {
        const owned: Record<string, LibraryRegistrySnapshot> =
          winRecord.__PlasmicHostlessRegistrations ||
          (winRecord.__PlasmicHostlessRegistrations = {});
        const entry = owned["antd-icons"] || (owned["antd-icons"] = {});
        const list = entry.__PlasmicComponentRegistry || (entry.__PlasmicComponentRegistry = []);
        list.push(...registry.slice(beforeLen));
      }
    }
    if (target.iconNames === undefined) {
      winRecord.__PlasmicAntdIconsFull = true;
    }
  });
  libraryRegistrationLocks.set(doc, task);
  try {
    await task;
  } finally {
    if (libraryRegistrationLocks.get(doc) === task) {
      libraryRegistrationLocks.delete(doc);
    }
  }
}

interface MaterialUiIconsRuntime {
  has(name: string): boolean;
  isFull(): boolean;
  getRegisteredNames(): string[];
  register(defs: MaterialUiIconsDataMap, opts?: { updateMeta?: boolean }): number;
}

async function execMaterialUiTarget(
  win: Window,
  target: Extract<HostLessPackageTarget, { kind: "material-ui" }>,
): Promise<void> {
  const winRecord = win as unknown as Record<string, any>;
  const doc = win.document;
  const previous = libraryRegistrationLocks.get(doc) ?? Promise.resolve();
  const task = previous.catch(() => undefined).then(async () => {
    const needIcons = target.iconNames === undefined || target.iconNames.length > 0;
    const dataPromise = needIcons
      ? fetchMaterialUiIconsData(getMaterialUiIconsDataUrl())
      : Promise.resolve(undefined);
    if (!winRecord.__PlasmicMuiIconsRuntime) {
      const before = beginLibraryRegistration(win, "material-ui");
      try {
        await scriptExecUrl(win, target.runtimeUrl, target.runtimeFallback);
        assert(win.document === doc, "Component library target navigated while loading");
        commitLibraryRegistration(win, "material-ui", before);
      } catch (error) {
        if (win.document === doc) {
          rollbackLibraryRegistration(win, before);
        }
        throw error;
      }
    }
    const data = await dataPromise;
    assert(win.document === doc, "Component library target navigated while loading");
    if (!needIcons || !data) {
      return;
    }
    const runtime = winRecord.__PlasmicMuiIconsRuntime as MaterialUiIconsRuntime | undefined;
    if (!runtime) {
      throw new Error("Missing material-ui icons runtime");
    }
    if (runtime.isFull()) {
      return;
    }
    if (target.iconNames === undefined) {
      runtime.register(data, { updateMeta: true });
      return;
    }
    const subset: MaterialUiIconsDataMap = {};
    for (const name of target.iconNames) {
      if (!runtime.has(name) && Object.hasOwn(data, name)) {
        subset[name] = data[name];
      }
    }
    if (Object.keys(subset).length > 0) {
      runtime.register(subset);
    }
  });
  libraryRegistrationLocks.set(doc, task);
  try {
    await task;
  } finally {
    if (libraryRegistrationLocks.get(doc) === task) {
      libraryRegistrationLocks.delete(doc);
    }
  }
}

/**
 * Executes a `HostLessPackageTarget` via a stable HTTP(S) URL so Chromium can
 * share HTTP cache and V8 compiled bytecode across iframes (Web and Desktop)
 * without redundant `fetch()` calls or double-retained source strings.
 */
export async function execHostLessPackageTarget(
  win: Window,
  pkgKey: string,
  target: HostLessPackageTarget,
  registerScript?: (source: string) => Promise<string | null>,
): Promise<void> {
  if (target.kind === "antd-icons") {
    await execAntdIconsTarget(win, target);
    return;
  }
  if (target.kind === "material-ui") {
    await execMaterialUiTarget(win, target);
    return;
  }
  if (target.kind === "url") {
    await execLibraryScriptUrlWithRegistrations(
      win,
      target.pkg,
      target.url,
      target.fallback,
      target.alternate,
    );
    return;
  }
  await execCachedLibraryScript(win, pkgKey, target.code, registerScript);
}

/**
 * Executes a library script via a stable HTTP(S) URL so Chromium can share
 * HTTP cache and V8 compiled bytecode across iframes (Web and Desktop)
 * instead of recompiling multi-MB ephemeral Blob URLs per frame. Managed
 * libraries register once per Studio session with Desktop's in-memory
 * script cache. Falls back seamlessly to scriptExecAsync when unavailable.
 */
export async function execCachedLibraryScript(
  win: Window,
  pkgKey: string,
  code: string,
  registerScript?: (source: string) => Promise<string | null>,
): Promise<void> {
  const doc = win.document;
  if (!registerScript) {
    await scriptExecAsync(win, code);
    return;
  }
  let entry = cachedLibraryScriptUrls.get(pkgKey);
  if (!entry || entry.code !== code) {
    const urlPromise = registerScript(code).catch(() => null);
    entry = { code, urlPromise };
    cachedLibraryScriptUrls.set(pkgKey, entry);
  }
  const url = await entry.urlPromise;
  assert(win.document === doc, "Component library target navigated while loading");
  if (!url) {
    // Allow future retries if registration returned null (e.g. transient error).
    if (cachedLibraryScriptUrls.get(pkgKey) === entry) {
      cachedLibraryScriptUrls.delete(pkgKey);
    }
    await scriptExecAsync(win, code);
    return;
  }
  await scriptExecUrl(win, url, async () => {
    // If the token rotated (404), drop the stale entry so future loads refresh.
    if (cachedLibraryScriptUrls.get(pkgKey) === entry) {
      cachedLibraryScriptUrls.delete(pkgKey);
    }
    return code;
  });
}
