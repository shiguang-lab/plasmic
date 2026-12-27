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

const unmanagedLibrarySources = new Map<
  string,
  { url: string; rawSource: string; wrappedCode: string }
>();

function unmanagedSourceKey(pkg: string, bundleName: string) {
  return `${pkg}\0${bundleName}`;
}

const SLIM_CANVAS_PACKAGES = new Set(["antd6", "material-ui"]);

const fetchUnmanagedHostLessPkg = memoize(
  async (pkg: string, version: string, canvasSlim = false) => {
    const bundleName =
      canvasSlim && SLIM_CANVAS_PACKAGES.has(pkg) ? `${pkg}-canvas` : pkg;
    const url = getUnmanagedHostLessPkgUrl(bundleName, version);
    try {
      const response = await fetch(url);
      if (!response.ok) {
        if (bundleName !== pkg) {
          return fetchUnmanagedHostLessPkg(pkg, version, false);
        }
        throw new Error(`Unable to load component library ${pkg}: ${response.status}`);
      }
      const rawSource = await response.text();
      const wrappedCode = withLibraryRegistrations(pkg, rawSource);
      unmanagedLibrarySources.set(unmanagedSourceKey(pkg, bundleName), {
        url,
        rawSource,
        wrappedCode,
      });
      return wrappedCode;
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

export async function getSortedHostLessPkgs(
  win: Window,
  api: LibraryApi,
  pkgs: string[],
  version: string,
  site?: Site,
  opts?: { canvasSlim?: boolean; slimPackages?: readonly string[] },
) {
  const doc = win.document;
  const slimAntd6 = !!opts?.canvasSlim;
  const slimSet = opts?.slimPackages ? new Set(opts.slimPackages) : undefined;
  const requests = await Promise.all(pkgs.map(async (name) => {
    const dependency = site ? getDependencyRelease(name, site) : undefined;
    const identity = site ? getHostLessPkgIdentity(name, site) : undefined;
    const release = dependency ?? (isManagedLibrary(name) ? await api.getHostlessLibraryRelease(name) : undefined);
    const canvasSlim =
      (slimSet ? slimSet.has(name) : slimAntd6 && name === "antd6")
        ? true
        : undefined;
    return Object.freeze({
      name,
      identity: identity ?? (release ? `${name}@${release.pkgId}:${release.version}` : name),
      release,
      ...(canvasSlim ? { canvasSlim } : {}),
    });
  }));
  assert(win.document === doc, "Component library target navigated while loading");
  return loadHostLessPackages(win, api, requests, version);
}

export interface HostLessPackageRequest {
  readonly name: string;
  readonly identity: string;
  readonly release?: Readonly<LibraryRelease>;
  readonly authoring?: boolean;
  readonly canvasSlim?: boolean;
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

// Versioning based on bundling made on platform/canvas-packages/esbuild.js
export function getVersionForCanvasPackages(window: Window | null) {
  if (!!(window as any)?.__Sub?.jsxRuntime) {
    return "-v2";
  }

  return "";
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
  rawSource: string,
): Promise<void> {
  const doc = win.document;
  const previous = libraryRegistrationLocks.get(doc) ?? Promise.resolve();
  const task = previous.catch(() => undefined).then(async () => {
    const before = beginLibraryRegistration(win, pkg);
    try {
      await scriptExecUrl(win, url, async () => rawSource);
      commitLibraryRegistration(win, pkg, before);
    } catch (error) {
      rollbackLibraryRegistration(win, before);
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

/**
 * Executes a library script via a stable HTTP(S) URL so Chromium can share
 * HTTP cache and V8 compiled bytecode across iframes (Web and Desktop)
 * instead of recompiling multi-MB ephemeral Blob URLs per frame. Unmanaged
 * hostless packages load straight from their immutable versioned static URL;
 * managed libraries register once per Studio session with Desktop's in-memory
 * script cache. Falls back seamlessly to scriptExecAsync when unavailable.
 */
export async function execCachedLibraryScript(
  win: Window,
  pkgKey: string,
  code: string,
  registerScript?: (source: string) => Promise<string | null>,
): Promise<void> {
  const unmanaged =
    unmanagedLibrarySources.get(unmanagedSourceKey(pkgKey, `${pkgKey}-canvas`)) ??
    unmanagedLibrarySources.get(unmanagedSourceKey(pkgKey, pkgKey));
  const matchedUnmanaged = unmanaged?.wrappedCode === code
    ? unmanaged
    : (() => {
        const alt = unmanagedLibrarySources.get(unmanagedSourceKey(pkgKey, pkgKey));
        return alt?.wrappedCode === code ? alt : undefined;
      })();
  if (matchedUnmanaged) {
    await execLibraryScriptUrlWithRegistrations(
      win,
      pkgKey,
      matchedUnmanaged.url,
      matchedUnmanaged.rawSource,
    );
    return;
  }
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
