const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { ProjectRevCache } = require("./project-rev-cache.cjs");

// Persist navigation, viewport state, and verified-by-fingerprint rev.data blobs.
class DesktopWorkspace {
  constructor(userData, studioOrigin, { revCache = new ProjectRevCache(path.join(userData, "project-rev-cache"), studioOrigin) } = {}) {
    this.file = path.join(userData, "workspace.json");
    this.origin = studioOrigin;
    this.routeFile = path.join(userData, "workspace-route.json");
    this.revCache = revCache;
    this.lastUrl = studioOrigin + "/";
    try {
      const url = JSON.parse(fs.readFileSync(this.routeFile, "utf8"));
      if (this.isWorkspaceUrl(url)) {
        this.lastUrl = url;
      }
    } catch (error) {
      if (error.code !== "ENOENT") {
        console.warn("Cannot read desktop route:", error.message);
      }
    }
    this.recent = [];
    try {
      this.recent = JSON.parse(fs.readFileSync(this.file, "utf8"))
        .filter((entry) => this.projectId(entry.url))
        .slice(0, 8);
    } catch (error) {
      if (error.code !== "ENOENT") {
        console.warn("Cannot read desktop workspace:", error.message);
      }
    }
  }
  projectId(url) {
    try {
      const parsed = new URL(url);
      return parsed.origin === this.origin
        ? parsed.pathname.match(/^\/projects\/([A-Za-z0-9_-]+)(?:\/|$)/)?.[1]
        : undefined;
    } catch {
      return undefined;
    }
  }
  isWorkspaceUrl(url) {
    try {
      const parsed = new URL(url);
      return (
        parsed.origin === this.origin &&
        /^\/(?:$|(?:projects|orgs|teams|workspaces|settings|playground|template-center|cms|content|copilot)(?:\/|$))/.test(
          parsed.pathname,
        )
      );
    } catch {
      return false;
    }
  }
  rememberUrl(url) {
    if (!this.isWorkspaceUrl(url) || url === this.lastUrl) {
      return false;
    }
    const temporary = this.routeFile + ".tmp";
    fs.writeFileSync(temporary, JSON.stringify(url));
    fs.renameSync(temporary, this.routeFile);
    this.lastUrl = url;
    return true;
  }
  remember(state) {
    const id = this.projectId(state.url);
    if (!id || !state.ready) {
      return false;
    }
    const entry = {
      url: state.url,
      name: state.editorContext?.projectName || id,
      editorView: state.editorContext?.editorView ?? null,
    };
    const recent = [
      entry,
      ...this.recent.filter((item) => this.projectId(item.url) !== id),
    ].slice(0, 8);
    return this.saveRecent(recent);
  }
  saveRecent(recent) {
    if (JSON.stringify(recent) === JSON.stringify(this.recent)) {
      return false;
    }
    const temporary = this.file + ".tmp";
    fs.writeFileSync(temporary, JSON.stringify(recent, null, 2));
    fs.renameSync(temporary, this.file);
    this.recent = recent;
    return true;
  }
  // Keep a single opening bound to its navigation and authenticated session.
  // The project and publication endpoints have different access rules and payloads.
  startOpening(session, destination, restoring = false) {
    this.clearStartupData();
    const id = this.projectId(destination);
    if (!id) return;
    const route = new URL(destination);
    if (!restoring && !/^\/projects\/[\w-]+(?:\/(?:-\/[^/]+|preview))?\/?$/.test(route.pathname)) return;
    const published = route.searchParams.get("publishedTemplate") === "true";
    const branchName = published ? undefined : route.searchParams.get("branch") || "main";
    const url = new URL(published ? `/api/v1/template-center/${id}/studio` : `/api/v1/projects/${id}`, this.origin);
    if (!published) {
      url.searchParams.set("includeStartup", "true");
      url.searchParams.set("branchName", JSON.stringify(branchName));
    }
    const controller = new AbortController();
    const options = {
      // Interactive opens follow the same session recovery as renderer API requests.
      bypassCustomProtocolHandlers: restoring,
      credentials: "include",
      redirect: restoring ? "manual" : "follow",
      cache: "no-store",
      signal: restoring ? AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) : controller.signal,
    };
    const cacheGeneration = this.revCache?.generation;
    const executeFetch = async (cachedEntry, retried = false) => {
      if (options.signal?.aborted) {
        throw options.signal.reason ?? new Error("Aborted");
      }
      const attemptGeneration = retried ? this.revCache?.generation : cacheGeneration;
      const activeCachedEntry =
        this.revCache && this.revCache.generation !== cacheGeneration
          ? undefined
          : cachedEntry;
      const fetchStarted = performance.now();
      const requestUrl = new URL(url.href);
      const requestOptions = published
        ? {
            ...options,
            headers: {
              ...(options.headers || {}),
              "x-plasmic-schema-protocol": "2",
            },
          }
        : {
            ...options,
            headers: {
              ...(options.headers || {}),
              "x-plasmic-schema-protocol": "2",
              ...(activeCachedEntry?.fingerprint
                ? { "x-plasmic-cached-rev": activeCachedEntry.fingerprint }
                : { "x-plasmic-rev-cache": "1" }),
            },
          };
      const response = await session.fetch(requestUrl.href, requestOptions);
      const ttfbMs = Math.round(performance.now() - fetchStarted);
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        return {
          status: response.status,
          failure: { httpStatus: response.status, error: body?.error, requestUrl: requestUrl.pathname + requestUrl.search },
        };
      }
      const rawHeader = (name, limit) => {
        const value = response.headers?.get?.(name);
        return typeof value === "string" && value.trim() ? value.trim().slice(0, limit) : undefined;
      };
      const contentEncoding = rawHeader("content-encoding", 32);
      const contentLength = Number(rawHeader("content-length", 32));
      const serverTiming = rawHeader("server-timing", 512);
      const rawRequestId = rawHeader("x-sg-request-id", 80) ?? rawHeader("x-request-id", 80);
      const requestId = rawRequestId && /^[\w-]{1,80}$/.test(rawRequestId) ? rawRequestId : undefined;
      const downloadStarted = performance.now();
      const text = await response.text();
      const downloadMs = Math.round(performance.now() - downloadStarted);
      const parseStarted = performance.now();
      const data = JSON.parse(text);
      const parseMs = Math.round(performance.now() - parseStarted);
      const matchesRoute = published
        ? !!data.project?.publishedTemplateVersion
        : data.startup?.projectId === id && data.startup.branchName === branchName;
      if (data.project?.id !== id || !matchesRoute) {
        throw new Error("Invalid project opening response");
      }
      let revCacheStatus = published ? "skip" : "miss";
      const currentUserId = data.startup?.selfInfo?.user?.id;
      const userMismatch =
        !!activeCachedEntry &&
        typeof currentUserId === "string" &&
        currentUserId !== activeCachedEntry.userId;
      if (!published && data.revCached === true) {
        const validHit =
          !!activeCachedEntry &&
          !userMismatch &&
          data.revFingerprint === activeCachedEntry.fingerprint &&
          data.rev?.id === activeCachedEntry.revId &&
          data.rev?.revision === activeCachedEntry.revision &&
          typeof currentUserId === "string";
        if (!validHit) {
          if (userMismatch) {
            void this.revCache?.clear().catch(() => {});
          } else {
            void this.revCache?.remove(id, branchName).catch(() => {});
          }
          if (!activeCachedEntry || options.signal?.aborted || retried) {
            throw new Error("Invalid cached project opening response");
          }
          return executeFetch(undefined, true);
        }
        data.rev.data = activeCachedEntry.data;
        delete data.revCached;
        revCacheStatus = "hit";
      } else if (
        !published &&
        this.revCache &&
        !options.signal?.aborted &&
        typeof data.revFingerprint === "string" &&
        typeof data.rev?.data === "string" &&
        typeof currentUserId === "string" &&
        data.rev?.id &&
        typeof data.rev?.revision === "number"
      ) {
        let writeGeneration = attemptGeneration;
        if (userMismatch && this.revCache.generation === attemptGeneration) {
          // Wipe other cached projects from the prior user before persisting the new user's revision.
          void this.revCache.clear().catch(() => {});
          writeGeneration = this.revCache.generation;
        }
        void this.revCache.write({
          userId: currentUserId,
          projectId: id,
          branchName,
          revId: data.rev.id,
          revision: data.rev.revision,
          fingerprint: data.revFingerprint,
          data: data.rev.data,
        }, writeGeneration).catch(() => {});
      }
      const depPkgs = Array.isArray(data.depPkgs) ? data.depPkgs : [];
      const depSizes = depPkgs.map(pkg =>
        typeof pkg?.model === "string"
          ? pkg.model.length
          : pkg?.model
            ? JSON.stringify(pkg.model).length
            : 0
      );
      const depPkgResourceCount = depPkgs.filter(pkg => typeof pkg?.modelResourceId === "string" && pkg.modelResourceId.length > 0).length;
      const topDepPkgBytes = [...depSizes].filter(size => size > 0).sort((a, b) => b - a).slice(0, 5);
      const metrics = {
        ttfbMs,
        downloadMs,
        parseMs,
        revCache: revCacheStatus,
        ...(retried ? { retried: true } : {}),
        bodyBytes: Buffer.byteLength(text, "utf8"),
        ...(Number.isFinite(contentLength) && contentLength > 0 ? { wireBytes: contentLength } : {}),
        ...(contentEncoding ? { contentEncoding } : {}),
        ...(serverTiming ? { serverTiming } : {}),
        ...(requestId ? { requestId } : {}),
        revBytes: typeof data.rev?.data === "string" ? data.rev.data.length : 0,
        depPkgCount: depPkgs.length,
        depPkgsBytes: depSizes.reduce((sum, size) => sum + size, 0),
        ...(depPkgResourceCount ? { depPkgResourceCount } : {}),
        ...(topDepPkgBytes.length ? { topDepPkgBytes } : {}),
        ...(data.startup ? { startupBytes: JSON.stringify(data.startup).length } : {}),
      };
      return { status: response.status, data, metrics };
    };
    const result = (published || !this.revCache
      ? Promise.resolve(undefined)
      : this.revCache.read(id, branchName)
    ).then(executeFetch).catch(error => ({ error }));
    const opening = { id, published, branchName, result, controller, options, expiresAt: Date.now() + 30000 };
    this.startupData = opening;
    this.startupTimer = setTimeout(() => this.clearStartupData(), 30000);
    this.startupTimer.unref();
    return opening;
  }
  async startupUrl(session, logPreflight, savedUrl = this.lastUrl) {
    const home = this.origin + "/";
    const opening = this.startOpening(session, savedUrl, true);
    if (!opening) return savedUrl;
    const { id, options } = opening;
    const started = performance.now();
    const preflight = { projectId: id, outcome: "failed" };
    try {
      const response = await opening.result;
      if (response.error) throw response.error;
      preflight.projectStatus = response.status;
      if (response.metrics) preflight.metrics = response.metrics;
      if (response.data) {
        preflight.outcome = "prefetched";
        return savedUrl;
      } else if (![401, 403, 404].includes(response.status)) {
        throw new Error(
          "Project access check failed (HTTP " + response.status + ")",
        );
      }
      // Permission errors can also mean an expired login. Keep the saved route
      // for sign-in and remove it only after IAM confirms a valid session.
      const login = await session.fetch(
        this.origin + "/api/auth/session",
        options,
      );
      preflight.sessionStatus = login.status;
      const status = await login.json();
      if (this.startupData !== opening) return savedUrl;
      if (login.status === 401 && status.authenticated === false) {
        preflight.outcome = "sign-in";
        return savedUrl;
      }
      if (!login.ok || status.authenticated !== true) {
        throw new Error("Cannot confirm desktop login");
      }
      this.rememberUrl(home);
      this.saveRecent(
        this.recent.filter((item) => this.projectId(item.url) !== id),
      );
      void this.revCache?.remove(id, opening.branchName).catch(() => {});
      preflight.outcome = "denied";
    } catch (error) {
      if (error.name === "TimeoutError") preflight.outcome = "timed-out";
      console.warn("Cannot check saved desktop project:", error.message);
    } finally {
      logPreflight?.({ ...preflight, durationMs: Math.round(performance.now() - started) });
    }
    return home;
  }
  clearStartupData() {
    clearTimeout(this.startupTimer);
    this.startupTimer = undefined;
    this.startupData?.controller.abort();
    this.startupData = undefined;
  }
  clearRevCache() {
    return this.revCache?.clear() ?? Promise.resolve();
  }
  async consumeStartupData(projectId, branchName, published = false) {
    const opening = this.startupData;
    if (!opening || opening.claimed || opening.id !== projectId || opening.branchName !== branchName ||
        opening.published !== published || Date.now() >= opening.expiresAt) return null;
    opening.claimed = true;
    clearTimeout(this.startupTimer);
    try {
      const { data, failure } = await opening.result;
      return this.startupData === opening ? data ?? failure ?? null : null;
    } finally {
      if (this.startupData === opening) this.clearStartupData();
    }
  }
  async refreshRecent(session) {
    const entries = [...this.recent];
    if (!entries.length) {
      return false;
    }
    const options = {
      bypassCustomProtocolHandlers: true,
      credentials: "include",
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    };
    try {
      const login = await session.fetch(
        this.origin + "/api/auth/session",
        options,
      );
      if (!login.ok || (await login.json()).authenticated !== true) {
        return false;
      }
      let catalog;
      const unavailable = new Set(
        await Promise.all(
          entries.map(async (entry) => {
            const id = this.projectId(entry.url);
            if (new URL(entry.url).searchParams.get("publishedTemplate") === "true") {
              catalog ??= session.fetch(this.origin + "/api/v1/template-center", options)
                .then(async response => response.ok ? (await response.json()).templates : undefined)
                .catch(() => undefined);
              const templates = await catalog;
              return Array.isArray(templates) && !templates.some(item => item.id === id && item.published) ? entry : undefined;
            }
            const url = new URL("/api/v1/projects", this.origin);
            url.searchParams.set("query", JSON.stringify("byIds"));
            url.searchParams.set("projectIds", JSON.stringify([id]));
            try {
              const response = await session.fetch(url.toString(), options);
              if ([403, 404].includes(response.status)) {
                return entry;
              }
              if (!response.ok) {
                return undefined;
              }
              const { projects } = await response.json();
              return Array.isArray(projects) &&
                !projects.some((project) => project.id === id)
                ? entry
                : undefined;
            } catch {
              return undefined;
            }
          }),
        ),
      );
      return this.saveRecent(
        this.recent.filter((entry) => !unavailable.has(entry)),
      );
    } catch (error) {
      console.warn("Cannot refresh recent desktop projects:", error.message);
      return false;
    }
  }
  async capture(controller) {
    const state = await controller.state();
    return this.remember(state);
  }
  savedEditorView(url) {
    const id = this.projectId(url);
    return id
      ? (this.recent.find((entry) => this.projectId(entry.url) === id)
          ?.editorView ?? null)
      : null;
  }
}

function canImportIntoDesign(state) {
  return !!(
    state?.ready &&
    state.editorContext?.canEdit &&
    (!state.editorContext.mode || state.editorContext.mode === "edit")
  );
}

function canExportArtboard(state) {
  return !!(
    state?.ready &&
    state.editorContext?.mode === "edit" &&
    state.editorContext.frameUuid
  );
}

function fileMenu({
  controller,
  workspace,
  session,
  getWindow,
  navigate,
  dialog,
  refresh,
  state: menuState,
  t = (x) => x,
}) {
  const run = (action) => async () => {
    try {
      await action();
    } catch (error) {
      console.error("Desktop operation failed", error);
      dialog.showErrorBox(t("Operation Failed"), t("Please try again"));
    }
  };
  return {
    id: "desktop-file",
    label: t("File"),
    submenu: [
      {
        id: "desktop-open-project",
        label: t("Open Project…"),
        accelerator: "CmdOrCtrl+O",
        click: run(async () => {
          const state = await controller.state();
          if (state.ready && state.editorContext?.canEdit) {
            await controller.dispatch("execute", { name: "save", input: {} });
          }
          await navigate(workspace.origin + "/");
        }),
      },
      {
        label: t("Recent Projects"),
        submenu: (workspace?.recent || []).length
          ? workspace.recent.map((entry) => ({
              label: entry.name || workspace.projectId(entry.url),
              click: run(async () => {
                if (await workspace.refreshRecent(session)) {
                  refresh();
                }
                if (!workspace.recent.some((item) => item.url === entry.url)) {
                  return;
                }
                const current = await controller.state([]);
                if (current.url !== entry.url) {
                  await controller.saveBeforeNavigation(current);
                  await navigate(entry.url);
                }
              }),
            }))
          : [{ label: t("No Recent Projects"), enabled: false }],
      },
      { type: "separator" },
      {
        id: "desktop-save",
        label: t("Save"),
        enabled: !!(menuState?.ready && menuState.editorContext?.canEdit),
        accelerator: "CmdOrCtrl+S",
        click: run(async () => {
          const state = await controller.state();
          if (!state.ready || !state.editorContext?.canEdit) {
            refresh();
            return;
          }
          await controller.dispatch("execute", { name: "save", input: {} });
          await workspace.capture(controller);
          refresh();
        }),
      },
      { type: "separator" },
      {
        id: "desktop-import-plasmic",
        label: t("Import .plasmic…"),
        click: run(async () => {
          const output = await dialog.showOpenDialog(getWindow(), {
            title: t("Import .plasmic"),
            filters: [
              { name: "Plasmic Project", extensions: ["plasmic"] },
            ],
            properties: ["openFile"],
          });
          if (output.canceled || !output.filePaths?.length) {
            return;
          }
          const filePath = output.filePaths[0];
          if (path.extname(filePath).toLowerCase() !== ".plasmic") {
            throw new Error(t("Please select a valid .plasmic file."));
          }
          const content = fs.readFileSync(filePath, "utf-8");
          const options = {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ data: content }),
            bypassCustomProtocolHandlers: true,
            credentials: "include",
            redirect: "manual",
            signal: AbortSignal.timeout(60000),
          };
          const res = await session.fetch(
            `${workspace.origin}/api/v1/projects/import`,
            options,
          );
          if (!res.ok) {
            throw new Error(t("Failed to import .plasmic file"));
          }
          const { projectId } = await res.json();
          if (projectId) {
            await controller.dispatch("open_design", { projectId });
          }
        }),
      },
      {
        id: "desktop-import-figma",
        label: t("Import from Figma…"),
        enabled: canImportIntoDesign(menuState),
        click: run(async () => {
          const state = await controller.state();
          if (!canImportIntoDesign(state)) {
            refresh();
            return;
          }
          const win = getWindow?.();
          const output = await dialog.showOpenDialog(win, {
            title: t("Import from Figma"),
            filters: [{ name: "Figma Design", extensions: ["fig"] }],
            properties: ["openFile"],
          });
          if (output.canceled || !output.filePaths?.length) {
            return;
          }
          const filePath = output.filePaths[0];
          if (path.extname(filePath).toLowerCase() !== ".fig") {
            throw new Error(t("Choose a .fig file saved from Figma."));
          }
          const bytes = fs.readFileSync(filePath);
          win?.focus?.();
          await controller.invoke(
            "editorFileAction",
            {
              action: "importFigma",
              file: {
                name: path.basename(filePath),
                bytes: new Uint8Array(bytes),
              },
            },
            30000,
          );
        }),
      },
      {
        id: "desktop-import-pen",
        label: t("Import from Pen…"),
        enabled: canImportIntoDesign(menuState),
        click: run(async () => {
          const state = await controller.state();
          if (!canImportIntoDesign(state)) {
            refresh();
            return;
          }
          getWindow?.()?.focus?.();
          await controller.invoke("editorFileAction", { action: "importPen" }, 30000);
        }),
      },
      { type: "separator" },
      {
        id: "desktop-export-selection",
        label: t("Export…"),
        accelerator: "CommandOrControl+Shift+E",
        enabled: canExportArtboard(menuState),
        click: run(async () => {
          const state = await controller.state();
          if (!state?.ready || !state.projectId) {
            refresh();
            return;
          }
          getWindow?.()?.focus?.();
          await controller.invoke(
            "editorFileAction",
            { action: "exportSelection" },
            30000,
          );
        }),
      },
      {
        id: "desktop-export",
        label: t("Export Artboard…"),
        enabled: canExportArtboard(menuState),
        click: run(async () => {
          const state = await controller.state();
          if (!canExportArtboard(state)) {
            refresh();
            return;
          }
          const output = await dialog.showSaveDialog(getWindow(), {
            title: t("Export Artboard"),
            defaultPath: "Artboard.png",
            filters: [
              { name: "PNG", extensions: ["png"] },
              { name: "PDF", extensions: ["pdf"] },
              { name: t("Static HTML Snapshot"), extensions: ["html"] },
            ],
          });
          if (output.canceled || !output.filePath) {
            return;
          }
          const format = path.extname(output.filePath).slice(1).toLowerCase();
          if (!["png", "pdf", "html"].includes(format)) {
            throw new Error(t("Choose PNG, PDF, or HTML format."));
          }
          // The native dialog owns overwrite confirmation. The public exporter writes
          // a new sibling file; replace the destination only after a complete export.
          const temporary = path.join(
            path.dirname(output.filePath),
            `.${path.basename(output.filePath)}.${randomUUID()}.${format}`,
          );
          try {
            await controller.dispatch("export_design", {
              frameUuid: state.editorContext.frameUuid,
              format,
              outputPath: temporary,
            });
            fs.renameSync(temporary, output.filePath);
          } finally {
            fs.rmSync(temporary, { force: true });
          }
        }),
      },
      {
        id: "desktop-export-plasmic",
        label: t("Export .plasmic…"),
        enabled: !!(menuState?.ready && menuState.projectId),
        click: run(async () => {
          const state = await controller.state();
          if (!state.ready || !state.projectId) {
            refresh();
            return;
          }
          if (state.editorContext?.canEdit) {
            await controller.dispatch("execute", { name: "save", input: {} });
          }
          const options = {
            bypassCustomProtocolHandlers: true,
            credentials: "include",
            redirect: "manual",
            cache: "no-store",
            signal: AbortSignal.timeout(30000),
          };
          const branchId = state.editorContext?.branchId;
          const projectRef =
            branchId && branchId !== "main"
              ? `${state.projectId}@${branchId}`
              : state.projectId;
          const res = await session.fetch(
            `${workspace.origin}/api/v1/projects/${projectRef}`,
            options,
          );
          if (!res.ok) {
            throw new Error(t("Failed to export .plasmic file"));
          }
          const { project, rev, depPkgs } = await res.json();
          const modelReads = new Map();
          const depBundles = await Promise.all(
            (depPkgs || []).map(async (info) => {
              let model = info.model;
              if (model === undefined && info.modelResourceId) {
                let read = modelReads.get(info.modelResourceId);
                if (!read) {
                  const headers = project?.publishedTemplateVersion
                    ? { "X-Plasmic-Published-Template": project.id }
                    : undefined;
                  read = session
                    .fetch(
                      `${workspace.origin}/api/v1/dependency-models/${encodeURIComponent(info.modelResourceId)}`,
                      headers ? { ...options, headers } : options,
                    )
                    .then(async (depRes) => {
                      if (!depRes.ok) {
                        throw new Error(t("Failed to export .plasmic file"));
                      }
                      return depRes.json();
                    });
                  modelReads.set(info.modelResourceId, read);
                }
                model = await read;
              }
              const parsedModel =
                typeof model === "string" ? JSON.parse(model) : model;
              if (!parsedModel) {
                throw new Error(t("Failed to export .plasmic file"));
              }
              return [info.id, parsedModel];
            }),
          );
          const projectName = project?.name || "project";
          const output = await dialog.showSaveDialog(getWindow(), {
            title: t("Export .plasmic"),
            defaultPath: `${projectName}.plasmic`,
            filters: [
              { name: "Plasmic Project", extensions: ["plasmic"] },
            ],
          });
          if (output.canceled || !output.filePath) {
            return;
          }
          const exportData = {
            format: "plasmic/project",
            version: 1,
            name: projectName,
            projectId: project?.id || state.projectId,
            exportedAt: new Date().toISOString(),
            bundles: [
              ...depBundles,
              [
                project?.id || state.projectId,
                rev?.data
                  ? typeof rev.data === "string"
                    ? JSON.parse(rev.data)
                    : rev.data
                  : null,
              ],
            ],
          };
          const temporary = path.join(
            path.dirname(output.filePath),
            `.${path.basename(output.filePath)}.${randomUUID()}.plasmic`,
          );
          try {
            fs.writeFileSync(
              temporary,
              JSON.stringify(exportData, null, 2),
              "utf-8",
            );
            fs.renameSync(temporary, output.filePath);
          } finally {
            fs.rmSync(temporary, { force: true });
          }
        }),
      },
      { type: "separator" },
      { role: "close", label: t("Close Window") },
    ],
  };
}
function updateFileMenuContext(menu, state) {
  menu.getMenuItemById("desktop-save").enabled = !!(
    state?.ready && state.editorContext?.canEdit
  );
  const canImportDesign = canImportIntoDesign(state);
  const importFigma = menu.getMenuItemById("desktop-import-figma");
  if (importFigma) {
    importFigma.enabled = canImportDesign;
  }
  const importPen = menu.getMenuItemById("desktop-import-pen");
  if (importPen) {
    importPen.enabled = canImportDesign;
  }
  menu.getMenuItemById("desktop-export").enabled = canExportArtboard(state);
  const exportSelection = menu.getMenuItemById("desktop-export-selection");
  if (exportSelection) {
    exportSelection.enabled = !!(state?.ready && state.projectId);
  }
  const exportPlasmic = menu.getMenuItemById("desktop-export-plasmic");
  if (exportPlasmic) {
    exportPlasmic.enabled = !!(state?.ready && state.projectId);
  }
}
module.exports = { DesktopWorkspace, fileMenu, updateFileMenuContext };
