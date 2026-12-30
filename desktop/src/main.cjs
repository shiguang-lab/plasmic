const {
  app,
  BrowserWindow,
  dialog,
  Menu,
  MenuItem,
  session,
  shell,
  clipboard,
  ipcMain,
  nativeTheme,
} = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const config = require("../desktop.config.json");
const appIcon = path.join(
  __dirname,
  "..",
  "assets",
  process.platform === "win32" ? "icon.ico" : "icon.png",
);
const { StudioWindow } = require("./studio-window.cjs");
const { createAssetHandler } = require("./asset-handler.cjs");
const { setExportHtmlProtocolEnabled } = require("./export-html-store.cjs");
const {
  MAX_SINGLE_BYTES: MAX_SCRIPT_CACHE_BYTES,
  clearScriptCache,
  registerScriptCache,
} = require("./script-cache-store.cjs");
const { forwardRemoteRequest } = require("./remote-fetch.cjs");
const { openBrowser } = require("./open-browser.cjs");
const { UnifiedAuthWindow, AUTH_PATH } = require("./unified-auth-window.cjs");
const { createSessionRecovery } = require("./session-recovery.cjs");
const { createDeviceCredentials } = require("./device-credentials.cjs");
const { DesktopDraftStore, createDraftHandler } = require("./drafts.cjs");
const { DesktopIdentity } = require("./identity.cjs");
const { LibraryCache } = require("./library-cache.cjs");
const { DesktopController } = require("./controller.cjs");
const { startRpc } = require("./local-rpc.cjs");
const { McpIntegrations } = require("./mcp-integrations.cjs");
const { mcpLaunch } = require("./mcp-launch.cjs");
const { createMcpSettings } = require("./mcp-settings.cjs");
const { createMcpGuide } = require("./mcp-guide.cjs");
const { createDesktopAppearance } = require("./ui-appearance.cjs");
const { createIsland, MODES, CLOSE_ACTIONS } = require("./island.cjs");
const desktopAppearance = createDesktopAppearance(
  nativeTheme.shouldUseDarkColors ? "dark" : "light",
);
const { createUpdates, acknowledgeMacUpdate } = require("./updates.cjs");
const { createUpdateDialog } = require("./update-dialog.cjs");
const {
  DesktopWorkspace,
  fileMenu,
  updateFileMenuContext,
} = require("./workspace.cjs");
const {
  DEFAULT_EDITOR_VIEW_MENU_STATE,
  normalizeEditorViewMenuState,
  sameEditorViewMenuState,
  viewMenu,
} = require("./view-menu.cjs");
const { attachWindowRecovery } = require("./window-recovery.cjs");
const { createLifecycleLog, lifecycleError } = require("./lifecycle-log.cjs");
const { createProjectOpenLog } = require("./project-open-log.cjs");
let lifecycleLog = () => {};
let projectOpenLog;
let controller, stopRpc, openMcpSettings, mcpGuide, updates, openUpdates, workspace, presentation;
let quitting = false;

let mainWindow;
let studioWindow;
let drafts;
let desktopSession;
let unifiedAuth;
let recoverSession;
let desktopLogin;
let desktopIdentity;
let macUpdateStartup;
let startingDesktop;
let restoringProject;
let desktopI18n;
const { createDesktopI18n } = require("./i18n.cjs");
const { ReferenceBrowser } = require("./reference-browser.cjs");
const {
  DesktopUnifiedLogin,
  AUTH_ORIGIN,
  APP_CALLBACK_URL,
} = require("./unified-login.cjs");
function trustedAuthSender(event) {
  return (
    mainWindow &&
    event.sender === studioWindow?.webContents &&
    event.senderFrame === event.sender.mainFrame &&
    new URL(event.senderFrame.url).origin === config.studioOrigin
  );
}
function trustedViewSender(event) {
  return mainWindow && studioWindow?.owns(event.sender) &&
    event.senderFrame === event.sender.mainFrame &&
    new URL(event.senderFrame.url).origin === config.studioOrigin;
}
function openDesktopPreview(event, url) {
  if (!trustedAuthSender(event)) {throw new Error("Invalid Studio page");}
  const parsed = new URL(url);
  if (
    parsed.origin !== config.studioOrigin ||
    !/^\/d\/[\w-]{10}$/.test(parsed.pathname)
  ) {
    throw new Error("Invalid preview URL");
  }
  return openBrowser(url);
}
const trustedOrigins = new Set([config.studioOrigin, config.canvasOrigin]);
function isInternal(url) {
  try {
    return trustedOrigins.has(new URL(url).origin);
  } catch {
    return false;
  }
}
function openExternal(url) {
  if (["https:", "http:"].includes(new URL(url).protocol)) {
    void shell.openExternal(url);
  }
}
function isUnifiedLogin(url) {
  const parsed = new URL(url);
  return parsed.origin === AUTH_ORIGIN && parsed.pathname === "/login";
}
function protectWindow(studio, contents) {
  const win = studio.window;
  for (const eventName of ["will-navigate", "will-redirect"]) {
    contents.on(eventName, (event, url) => {
      if (win === mainWindow && isUnifiedLogin(url)) {
        event.preventDefault();
        void unifiedAuth.show(url);
      } else if (!isInternal(url)) {
        event.preventDefault();
        openExternal(url);
      }
    });
  }
  contents.setWindowOpenHandler(({ url }) => {
    if (win === mainWindow && isUnifiedLogin(url)) {
      void unifiedAuth.show(url);
      return { action: "deny" };
    }
    const parsed = new URL(url);
    if (
      parsed.origin === config.studioOrigin &&
      /^\/d\/[\w-]{10}$/.test(parsed.pathname)
    ) {
      void openBrowser(url);
      return { action: "deny" };
    }
    if (!isInternal(url)) {
      openExternal(url);
      return { action: "deny" };
    }
    void (async () => {
      await controller.saveBeforeNavigation(await controller.state([]));
      await studio.loadURL(url);
    })().catch((error) => {
      console.error("Desktop navigation failed", error);
      dialog.showErrorBox(
        desktopI18n.t("Operation Failed"),
        desktopI18n.t("Please try again"),
      );
    });
    return { action: "deny" };
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
}

async function startDesktop() {
  lifecycleLog("startup.begin");
  if (process.platform === "darwin") {
    await (macUpdateStartup ??= acknowledgeMacUpdate(app, false));
  }
  if (process.platform === "darwin") {
    app.dock.setIcon(appIcon);
  }
  const root = path.join(__dirname, "..", "renderer");
  desktopI18n ??= createDesktopI18n(
    path.join(root, "ui-locales"),
    app.getPreferredSystemLanguages(),
  );
  const { t } = desktopI18n;
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "desktop-assets.json"), "utf8"),
  );
  if (
    manifest.studioOrigin !== config.studioOrigin ||
    manifest.canvasOrigin !== config.canvasOrigin ||
    manifest.webImage !== config.webImage ||
    !fs.existsSync(path.join(root, "index.html"))
  ) {
    throw new Error(
      "Bundled assets do not match desktop.config.json; run npm run assets.",
    );
  }
  app.setAboutPanelOptions({
    applicationName: "Plasmic",
    applicationVersion: app.getVersion(),
    version: `${manifest.build.kind} · ${manifest.build.revision?.slice(0, 10) || "unknown"}${manifest.build.dirty ? " + local changes" : ""}\nRenderer ${manifest.build.rendererHash.slice(0, 12)}\nBuilt ${manifest.build.builtAt}`,
  });
  projectOpenLog ??= createProjectOpenLog(app.getPath("userData"), config);
  if (!desktopSession) {
    // Per-window/session overrides do not reach cross-origin Studio frames.
    app.userAgentFallback = `${app.userAgentFallback} PlasmicDesktop/${process.platform}`;
    desktopSession = session.fromPartition("persist:plasmic-desktop");
    projectOpenLog.attachSession(desktopSession);
    desktopLogin = new DesktopUnifiedLogin({
      session: desktopSession,
      studioOrigin: config.studioOrigin,
      credentials: createDeviceCredentials({
        file: path.join(app.getPath("userData"), "device-session.json"),
      }),
    });
    desktopIdentity = new DesktopIdentity({
      session: desktopSession,
      studioOrigin: config.studioOrigin,
      prepare: async () => {
        if (desktopLogin.signingIn || desktopLogin.signingOut) throw new Error("Desktop sign-in is changing; retry the operation");
        if (!await desktopLogin.restore()) desktopIdentity.expire();
        if (desktopLogin.signingIn || desktopLogin.signingOut) throw new Error("Desktop sign-in is changing; retry the operation");
      },
      fetchIdentity: () => controller.requestStudio("/api/v1/auth/self", undefined, AbortSignal.timeout(10_000)),
    });
    desktopLogin.on("session-changed", () => {
      desktopIdentity.invalidate();
      studioWindow?.invalidateDashboard();
    });
    desktopIdentity.on("changed", () => {
      workspace?.clearStartupData();
      clearScriptCache();
    });
    app.once("will-quit", () => desktopIdentity.dispose());
    const proxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
    if (proxy) {
      await desktopSession.setProxy({
        proxyRules: proxy,
        proxyBypassRules: process.env.NO_PROXY || "",
      });
    }
    desktopSession.setPermissionRequestHandler(
      (contents, permission, callback, details) => {
        callback(
          isInternal(details.requestingUrl || contents.getURL()) &&
            [
              "clipboard-read",
              "clipboard-sanitized-write",
              "fullscreen",
            ].includes(permission),
        );
      },
    );
    const libraryCache = new LibraryCache({
      directory: path.join(app.getPath("userData"), "library-cache"),
      studioOrigin: config.studioOrigin,
      buildId: manifest.build.rendererHash,
      identity: desktopIdentity,
      remoteFetch: fetchRemote,
    });
    workspace ??= new DesktopWorkspace(
      app.getPath("userData"),
      config.studioOrigin,
    );
    desktopLogin.on("session-changed", () => {
      if (desktopLogin.signingOut || desktopLogin.signingIn || !desktopLogin.expiresAt) {
        clearScriptCache();
      }
      if (desktopLogin.signingOut) {
        void libraryCache.clear().catch(error => console.warn("Cannot clear library cache:", error.message));
      }
      if (desktopLogin.signingOut || desktopLogin.signingIn || !desktopLogin.expiresAt) {
        void workspace.clearRevCache().catch(error => console.warn("Cannot clear project rev cache:", error.message));
      }
    });
    setExportHtmlProtocolEnabled(true);
    desktopSession.protocol.handle(
      "https",
      createAssetHandler({
        root,
        ...config,
        bridgePath: path.join(__dirname, "editor-bridge.js"),
        authPagePath: path.join(__dirname, "unified-login.html"),
        updateUiPath: path.join(__dirname, "update-ui.js"),
        updateDialogPath: path.join(__dirname, "update-dialog.js"),
        mcpGuideUiPath: path.join(__dirname, "mcp-guide-ui.js"),
        rendererI18nPath: path.join(__dirname, "renderer-i18n.js"),
        bundledFontCss: fs
          .readdirSync(path.join(root, "static/desktop-fonts"))
          .filter((file) => file.endsWith(".css"))
          .map((file) =>
            fs.readFileSync(
              path.join(root, "static/desktop-fonts", file),
              "utf8",
            ),
          )
          .join("\n"),
        remoteFetch: (request) => libraryCache.fetch(request),
      }),
    );
    async function fetchRemote(request) {
      const url = new URL(request.url);
      const api =
        url.origin === config.studioOrigin &&
        url.pathname.startsWith("/api/v1/");
      const logout =
        url.origin === config.studioOrigin &&
        url.pathname === "/api/auth/logout" &&
        request.method === "POST";
      if (logout) {
        clearScriptCache();
        await libraryCache.clear().catch(error => console.warn("Cannot clear library cache:", error.message));
        await workspace?.clearRevCache().catch(error => console.warn("Cannot clear project rev cache:", error.message));
      }
      if (api || logout) {
        try {
          await desktopLogin.restore();
        } catch (error) {
          console.warn("Cannot restore desktop session:", error.message);
        }
      }
      const retry = api ? request.clone() : undefined;
      const response = await forwardRemoteRequest(desktopSession, request);
      if (api && response.status === 401) desktopIdentity.expire();
      if (logout && response.ok) {
        await desktopLogin.signOut().catch((error) => {
          console.warn(
            "Cannot clean up revoked device tokens:",
            error.message,
          );
        });
      }
      if (await recoverSession(response, request.url)) {
        return forwardRemoteRequest(desktopSession, retry);
      }
      return response;
    }
  }
  const studioWebPreferences = {
      devTools: !app.isPackaged,
      session: desktopSession,
      preload: path.join(__dirname, "preload.cjs"),
      additionalArguments: [
        `--shiguang-system-languages=${JSON.stringify(app.getPreferredSystemLanguages())}`,
      ],
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false,
    };
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1100,
    minHeight: 720,
    title: "Plasmic",
    icon: appIcon,
    show: false,
    backgroundColor:
      desktopAppearance.snapshot() === "dark" ? "#15161b" : "#eceef3",
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 24, y: 22 } }
      : process.platform === "win32"
        ? {
            titleBarStyle: "hidden",
            titleBarOverlay: {
              color: "#15161b",
              symbolColor: "#edeef5",
              height: 40,
            },
          }
        : {}),
    webPreferences: { ...studioWebPreferences, preload: undefined },
  });
  studioWindow = new StudioWindow(mainWindow, {
    webPreferences: studioWebPreferences,
    studioOrigin: config.studioOrigin,
    projectId: (url) => workspace?.projectId(url),
    backgroundColor: desktopAppearance.snapshot() === "dark" ? "#15161b" : "#eceef3",
    beforeNavigate: async () => {
      if (workspace?.projectId(studioWindow.webContents.getURL()) && !studioWindow.webContents.isCrashed()) {
        const backup = await controller.invoke("flushDraft", {}, 10000);
        if (!backup.protected) throw new Error(t("Edits are not saved"));
        await capture();
      }
    },
  });
  const studio = studioWindow;
  studio.on("navigation-error", (error) => {
    console.error("Desktop navigation failed:", error);
    dialog.showErrorBox(t("Operation Failed"), t("Please try again"));
  });
  studio.on("contents-deactivated", (contents) => {
    controller?.cancelPending(contents, "Desktop view deactivated");
    controller?.browser?.hide();
    drafts?.reset();
    if (contents === studio.editor?.webContents) {
      setEditorViewState(DEFAULT_EDITOR_VIEW_MENU_STATE);
    }
  });
  const refreshMcpGuide = (targetContents) => {
    if (!restoringProject) {
      void mcpGuide?.refresh(targetContents);
    }
  };
  mainWindow.on("show", () => {
    refreshMcpGuide();
  });
  studio.on("contents-created", (contents) => {
    contents.on("did-finish-load", () => {
      refreshMcpGuide(contents);
    });
  });
  studio.on("contents-activated", (contents) => {
    if (contents !== studio.editor?.webContents) {
      setEditorViewState(DEFAULT_EDITOR_VIEW_MENU_STATE);
    }
    refreshMcpGuide(contents);
  });
  studio.on("contents-released", contents => {
    controller?.cancelPending(contents, "Desktop view closed");
    if (contents === studio.editor?.webContents || !studio.editor) {
      setEditorViewState(DEFAULT_EDITOR_VIEW_MENU_STATE);
    }
  });
  const appearanceWindow = mainWindow;
  if (process.platform === "darwin") {
    const alignWindowButtons = () => {
      if (!appearanceWindow.isDestroyed() && !appearanceWindow.isFullScreen()) {
        appearanceWindow.setWindowButtonPosition({ x: 24, y: 22 });
      }
    };
    for (const event of [
      "show",
      "focus",
      "blur",
      "resize",
      "resized",
      "restore",
      "leave-full-screen",
    ]) {
      appearanceWindow.on(event, () => setImmediate(alignWindowButtons));
    }
  }
  const syncWindowAppearance = (appearance) => {
    if (appearanceWindow.isDestroyed()) {
      return;
    }
    const dark = appearance === "dark";
    appearanceWindow.setBackgroundColor(dark ? "#15161b" : "#eceef3");
    for (const view of [studio.dashboard, studio.editor]) view?.setBackgroundColor(dark ? "#15161b" : "#eceef3");
    studio.backgroundColor = dark ? "#15161b" : "#eceef3";
    if (process.platform === "win32") {
      appearanceWindow.setTitleBarOverlay({
        color: dark ? "#15161b" : "#eceef3",
        symbolColor: dark ? "#edeef5" : "#252936",
        height: 40,
      });
    }
  };
  syncWindowAppearance(desktopAppearance.snapshot());
  const stopAppearance = desktopAppearance.subscribe(syncWindowAppearance);
  mainWindow.once("closed", stopAppearance);
  unifiedAuth = new UnifiedAuthWindow(
    studio,
    config.studioOrigin,
    openBrowser,
    desktopLogin,
  );
  recoverSession = createSessionRecovery({
    session: desktopSession,
    studioOrigin: config.studioOrigin,
    auth: unifiedAuth,
    restore: () => desktopLogin.restore({ force: true }),
    isActive: () => desktopLogin.isActive(),
  });
  const userActivity = () => {
    refreshMcpGuide();
    void desktopLogin.noteActivity().catch((error) => {
      console.warn("Cannot restore desktop session:", error.message);
    });
  };
  mainWindow.on("focus", userActivity);
  if (!controller) {
    const integrations = new McpIntegrations({
      userData: app.getPath("userData"),
      ...mcpLaunch(app),
    });
    integrations.restore();
    openMcpSettings = createMcpSettings(
      integrations,
      () => mainWindow,
      desktopI18n,
      desktopAppearance,
      () => mcpGuide?.markConfigured(),
    );
    mcpGuide = createMcpGuide({
      userData: app.getPath("userData"),
      integrations,
      identity: desktopIdentity,
      getStudio: () => studioWindow,
      getWindow: () => mainWindow,
      getMode: () => presentation?.mode ?? "window",
      openMcpSettings,
      studioOrigin: config.studioOrigin,
    });
    ipcMain.handle("desktop:mcp-guide", (event, command) => {
      if (!trustedViewSender(event)) {
        throw new Error("Invalid Studio page");
      }
      if (command === "status") {
        return mcpGuide.refresh(event.sender);
      }
      if (command === "open") {
        return mcpGuide.open();
      }
      if (command === "dismiss") {
        return mcpGuide.dismiss();
      }
      throw new Error("Invalid MCP guide command");
    });
    desktopIdentity.on("changed", () => {
      refreshMcpGuide();
    });
    ipcMain.handle("desktop:ui-appearance", (event, value) => {
      if (!trustedViewSender(event)) {
        throw new Error("Invalid Studio page");
      }
      desktopAppearance.set(value);
      return desktopAppearance.snapshot();
    });
    ipcMain.handle("desktop:startup-data", async (event, projectId, branchName, published = false) => {
      if (!trustedAuthSender(event)) {
        throw new Error("Invalid Studio page");
      }
      const documentUrl = new URL(event.senderFrame.url);
      if (workspace.projectId(documentUrl.href) !== projectId ||
          (documentUrl.searchParams.get("publishedTemplate") === "true") !== published ||
          (!published && (documentUrl.searchParams.get("branch") || "main") !== branchName)) return null;
      const restore = restoringProject;
      if (restore?.url === event.senderFrame.url) {
        if (await restore.checked !== restore.url) {
          // The main process owns the fallback navigation. Hold this read
          // until the rejected project document has been retired.
          await restore.finished.promise;
          throw new Error("The saved project was not restored");
        }
        if (!trustedAuthSender(event)) throw new Error("Invalid Studio page");
      }
      const epoch = desktopIdentity.epoch;
      const data = await workspace.consumeStartupData(projectId, branchName, published);
      return trustedAuthSender(event) && desktopIdentity.epoch === epoch ? data : null;
    });
    ipcMain.handle("desktop:saved-editor-view", (event, projectId) => {
      if (
        !trustedAuthSender(event) ||
        workspace?.projectId(event.senderFrame.url) !== projectId
      ) {
        throw new Error("Invalid Studio project");
      }
      return workspace.savedEditorView(event.senderFrame.url);
    });
    ipcMain.handle("desktop:ui-locale", (event, value) => {
      if (!trustedViewSender(event)) {
        throw new Error("Invalid Studio page");
      }
      if (value !== undefined) {
        desktopI18n.setLocale(value);
      }
      return desktopI18n.snapshot();
    });
    ipcMain.handle("desktop:auth-command", (event, command) => {
      if (
        !trustedAuthSender(event) ||
        new URL(event.senderFrame.url).pathname !== AUTH_PATH
      ) {
        throw new Error("Invalid login page");
      }
      if (
        command === "copy-link" &&
        unifiedAuth.authorizationUrl &&
        unifiedAuth.status.phase === "waiting"
      ) {
        clipboard.writeText(unifiedAuth.authorizationUrl);
        return {
          ...unifiedAuth.status,
          copied: true,
          authorizationUrl: unifiedAuth.authorizationUrl,
        };
      }
      return unifiedAuth.command(command);
    });
    controller = new DesktopController(
      () => studioWindow,
      config,
      () => startingDesktop,
      () => desktopLogin.noteActivity(),
      createLifecycleLog(app.getPath("userData"), undefined, "metadata.log"),
    );
    drafts = createDraftHandler({
      store: new DesktopDraftStore(path.join(app.getPath("userData"), "drafts")),
      origin: config.studioOrigin,
      trustedSender: trustedAuthSender,
      projectId: (url) => workspace.projectId(url),
      currentUser: async () => (await desktopIdentity.read()).user?.id,
    });
    desktopIdentity.on("changed", () => drafts.invalidate());
    ipcMain.handle("desktop:drafts", (event, command, input) => drafts.command(event, command, input));
    const { ComponentCandidates, nasComponentSearch } = require("./component-candidates.cjs");
    const { createComponentReuseHandler } = require("./component-reuse-handler.cjs");
    const componentReuse = createComponentReuseHandler({
      service: new ComponentCandidates(nasComponentSearch(desktopSession, config.studioOrigin)),
      origin: config.studioOrigin, trustedSender: trustedAuthSender,
      projectId: (url) => workspace.projectId(url), currentUser: async () => (await desktopIdentity.read()).user?.id,
    });
    desktopIdentity.on("changed", () => componentReuse.reset());
    ipcMain.handle("desktop:component-reuse", (event, command, input) => componentReuse.command(event, command, input));
    app.once("will-quit", () => { void componentReuse.close(); });
    presentation = createIsland({ getWindow: () => mainWindow, getStudio: () => studioWindow, controller, identity: desktopIdentity, isQuitting: () => quitting,
      i18n: desktopI18n, appearance: desktopAppearance, config,
      signIn: () => unifiedAuth.begin(),
      changed: (mode) => {
        const menu = Menu.getApplicationMenu();
        const activeMode = menu?.getMenuItemById(`presentation-${mode}`);
        const activeCloseAction = menu?.getMenuItemById(`close-action-${presentation.closeAction}`);
        if (activeMode) {activeMode.checked = true;}
        if (activeCloseAction) {activeCloseAction.checked = true;}
        refreshMcpGuide();
      },
    });
    controller.browser = new ReferenceBrowser({
      getParent: () => mainWindow,
      getStudio: () => studioWindow,
      dispatch: (method, input) => controller.dispatch(method, input),
      getImportContext: (input) => controller.browserImportContext(input),
      importHtml: (input) => controller.importBrowserHtml(input),
      uploadImage: (data) => controller.uploadImage(data),
      locate: (result) => controller.locateBrowserImport(result),
      undo: (result) => controller.undoBrowserImport(result),
      i18n: desktopI18n,
      appearance: desktopAppearance,
    });
    ipcMain.handle("desktop:view-state", (event) => {
      if (!trustedViewSender(event)) throw new Error("Invalid Desktop view");
      return { active: event.sender === studioWindow.webContents };
    });
    ipcMain.handle("desktop:navigate", (event, value) => {
      if (!trustedAuthSender(event) || typeof value !== "string") throw new Error("Invalid Studio navigation");
      const url = new URL(value, config.studioOrigin);
      if (!workspace.isWorkspaceUrl(url.href)) throw new Error("Invalid Studio destination");
      return studioWindow.loadURL(url.href);
    });
    ipcMain.handle("desktop:open-preview", openDesktopPreview);
    const activeLayerExports = new Map();
    ipcMain.handle("desktop:export-layers", async (event, payload) => {
      if (!trustedAuthSender(event)) {
        throw new Error("Invalid Studio page");
      }
      if (!payload || typeof payload !== "object" || !Array.isArray(payload.items)) {
        throw new Error("Invalid export payload");
      }
      const { exportLayers } = require("./layer-export.cjs");
      const requestId =
        typeof payload.requestId === "string" && payload.requestId
          ? payload.requestId
          : undefined;
      const abortController = new AbortController();
      if (requestId) {
        activeLayerExports.set(requestId, abortController);
      }
      try {
        return await exportLayers({
          studio: studioWindow,
          dialogWindow: mainWindow,
          items: payload.items,
          mode: payload.mode || "save",
          zip: Boolean(payload.zip),
          mergePdf: Boolean(payload.mergePdf),
          defaultName:
            typeof payload.defaultName === "string"
              ? payload.defaultName
              : "Exports",
          signal: abortController.signal,
          onProgress: (progress) => {
            if (requestId && !event.sender.isDestroyed()) {
              event.sender.send("desktop:export-layers-progress", {
                requestId,
                ...progress,
              });
            }
          },
        });
      } finally {
        if (requestId) {
          activeLayerExports.delete(requestId);
        }
      }
    });
    ipcMain.handle("desktop:export-layers-cancel", (event, requestId) => {
      if (!trustedAuthSender(event)) {
        throw new Error("Invalid Studio page");
      }
      const ac = activeLayerExports.get(requestId);
      if (ac) {
        ac.abort();
        activeLayerExports.delete(requestId);
        return true;
      }
      return false;
    });
    ipcMain.handle("desktop:script-cache-register", (event, code) => {
      if (!trustedAuthSender(event)) {
        throw new Error("Invalid Studio page");
      }
      if (
        typeof code !== "string" ||
        code.length === 0 ||
        code.length > MAX_SCRIPT_CACHE_BYTES
      ) {
        return null;
      }
      const entry = registerScriptCache(code);
      return entry ? `${config.canvasOrigin}${entry.path}` : null;
    });
    ipcMain.handle("desktop:open-reference-browser", (event) => {
      if (!trustedAuthSender(event)) {throw new Error("Invalid Studio page");}
      return controller.dispatch("browser", { action: "open" });
    });
    ipcMain.on("desktop:editor-view-menu-state", (event, nextState) => {
      if (!trustedAuthSender(event)) {
        return;
      }
      if (nextState?.available && !workspace.projectId(event.senderFrame.url)) {
        return;
      }
      setEditorViewState(nextState);
    });
    stopRpc = await startRpc(app.getPath("userData"), (method, input, caller, signal) =>
      controller.dispatch(method, input, caller, signal),
      (caller) => controller.clearCallerActivity(caller.id),
    );
    lifecycleLog("rpc.listening");
    app.once("will-quit", () => {
      lifecycleLog("cleanup.begin");
      presentation.dispose();
      controller.close();
      void drafts.close().then(() => lifecycleLog("drafts.closed"), error => lifecycleLog("drafts.close-failed", { error: lifecycleError(error) }));
      void stopRpc().then(() => lifecycleLog("rpc.closed"), error => lifecycleLog("rpc.close-failed", { error: lifecycleError(error) }));
    });
  }
  workspace ??= new DesktopWorkspace(
    app.getPath("userData"),
    config.studioOrigin,
  );
  const win = mainWindow;
  presentation.attach(win);
  const updateDialogs = new Map();
  const attachUpdateDialog = contents => {
    if (updateDialogs.has(contents)) return;
    updateDialogs.set(contents, createUpdateDialog(updates, win, contents));
    contents.once("destroyed", () => updateDialogs.delete(contents));
  };
  let scheduledDocument;
  const startOpening = url => {
    const started = performance.now();
    const opening = workspace.startOpening(desktopSession, url);
    if (opening) void opening.result.then(({ status, data, metrics }) => {
      projectOpenLog.preflight({
        source: "navigation", projectId: opening.id, publishedTemplate: opening.published,
        projectStatus: status, outcome: data ? "prefetched" : "failed",
        durationMs: Math.round(performance.now() - started),
        ...(metrics ? { metrics } : {}),
      });
    });
  };
  studio.on("will-load", (url, startupCheck) => {
    scheduledDocument = url;
    if (!startupCheck) startOpening(url);
  });
  win.once("closed", () => workspace.clearStartupData());
  const attachContents = (contents) => {
    require("./error-log.cjs").attachErrorLog(contents, app.getPath("userData"));
    projectOpenLog.attachContents(contents, url => workspace.projectId(url));
    contents.on("console-message", event => controller.recordMetadataStage(contents, event));
    contents.on("before-input-event", userActivity);
    contents.on("before-mouse-event", (_event, mouse) => {
      if (["mouseDown", "mouseWheel"].includes(mouse.type)) userActivity();
    });
    protectWindow(studio, contents);
    contents.on("did-start-navigation", details => {
      if (contents !== studio.webContents || !details.isMainFrame || details.isSameDocument) return;
      desktopIdentity.expire();
      drafts.reset();
      // Chromium reloads and direct document navigations can bypass StudioWindow.loadURL.
      if (details.url !== scheduledDocument) startOpening(details.url);
      scheduledDocument = undefined;
    });
    contents.on("did-navigate", (_event, url) => {
      if (contents === studio.webContents && url !== restoringProject?.url) workspace.rememberUrl(url);
    });
    contents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
      if (contents === studio.webContents && isMainFrame) workspace.rememberUrl(url);
    });
    presentation.attachContents(contents);
    attachWindowRecovery(studio, { controller, dialog, homeUrl: config.studioOrigin + "/", t }, contents);
    if (updates) attachUpdateDialog(contents);
  };
  studio.on("contents-created", attachContents);
  attachContents(studio.webContents);
  let menuState;
  let editorViewState = DEFAULT_EDITOR_VIEW_MENU_STATE;
  let openMenus = 0;
  let pendingMenuRebuild = false;
  const scheduleMenuRebuild = () => {
    if (win.isDestroyed()) {
      return;
    }
    if (openMenus > 0) {
      pendingMenuRebuild = true;
      return;
    }
    buildMenu();
  };
  const setEditorViewState = (nextState) => {
    const normalized = normalizeEditorViewMenuState(nextState);
    if (sameEditorViewMenuState(editorViewState, normalized)) {
      return;
    }
    editorViewState = normalized;
    scheduleMenuRebuild();
  };
  let checkpoint;
  const capture = () => {
    workspace.rememberUrl(studio.webContents.getURL());
    return (checkpoint ??= controller
      .state()
      .then((state) => {
        menuState = state;
        const menu = Menu.getApplicationMenu();
        if (menu) {
          updateFileMenuContext(menu, state);
        }
        return workspace.remember(state);
      })
      .catch((error) => {
        console.warn("Cannot record desktop workspace:", error.message);
      })
      .finally(() => {
        checkpoint = undefined;
      }));
  };
  const workspaceTimer = setInterval(() => {
    if (studio.webContents.isLoadingMainFrame() || studio.webContents.isCrashed()) {
      return;
    }
    void capture().then((changed) => {
      if (changed) {
        scheduleMenuRebuild();
      }
    });
  }, 5000);
  let closeRequest, quitRequested = false;
  const finishQuit = async () => {
    await updates?.prepareQuit();
    quitting = true;
    lifecycleLog("quit.approved");
    app.quit();
  };
  const protectDraftBeforeQuit = async () => {
    if (win.isDestroyed() || studio.webContents.isCrashed() || !workspace.projectId(studio.webContents.getURL())) {return true;}
    lifecycleLog("quit.draft-flush-begin");
    try {
      if ((await controller.invoke("flushDraft", {}, 10000)).protected) {
        lifecycleLog("quit.draft-protected");
        return true;
      }
    } catch (error) {
      lifecycleLog("quit.draft-flush-failed", { error: lifecycleError(error) });
      console.warn("Cannot flush local draft:", error.message);
    }
    lifecycleLog("quit.draft-confirmation");
    const result = await dialog.showMessageBox(win, {
      type: "warning", message: t("Edits are not saved"),
      detail: t("Your latest edits could not be backed up on this device. Quitting may discard them."),
      buttons: [t("Cancel"), t("Quit Plasmic")], defaultId: 0, cancelId: 0, noLink: true,
    });
    return result.response === 1;
  };
  win.on("close", (event) => {
    lifecycleLog("window.close-requested", { mode: presentation.mode, closeAction: presentation.closeAction, quitting });
    if (quitting || studio.webContents.isCrashed()) {
      return;
    }
    event.preventDefault();
    if (closeRequest) {return;}
    closeRequest = (async () => {
      const action = updates?.skipQuitProtection
        ? "quit"
        : presentation.mode === "island" ? "island" : await presentation.closingAction();
      if (!action || quitting || win.isDestroyed()) {return;}
      if (updates?.skipQuitProtection) {
        lifecycleLog("quit.update-bypass-draft");
        await finishQuit();
        return;
      }
      await capture();
      if (action === "quit" && !(await protectDraftBeforeQuit())) {
        quitRequested = false;
        updates?.cancelInstall?.();
        lifecycleLog("quit.cancelled");
        return;
      }
      if (quitting || win.isDestroyed()) {return;}
      if (action === "island") {
        await presentation.setMode("island");
        lifecycleLog("window.closed-to-island");
      }
      else { await finishQuit(); }
    })().catch((error) => {
      lifecycleLog("window.close-failed", { error: lifecycleError(error) });
      console.error("Cannot close main window:", error);
      dialog.showErrorBox(t("Operation Failed"), t("Please try again"));
    }).finally(() => {
      closeRequest = undefined;
      if (quitRequested && !quitting && !win.isDestroyed()) {
        quitRequested = false;
        app.quit();
      }
    });
  });
  const beforeQuit = (event) => {
    if (quitting) {
      return;
    }
    event.preventDefault();
    if (closeRequest) {
      quitRequested = true;
      lifecycleLog("quit.deferred");
      return;
    }
    closeRequest = (async () => {
      if (updates?.skipQuitProtection) {
        lifecycleLog("quit.update-bypass-draft");
        await finishQuit();
        return;
      }
      await capture();
      if (!(await protectDraftBeforeQuit())) {
        updates?.cancelInstall?.();
        lifecycleLog("quit.cancelled");
        return;
      }
      await finishQuit();
    })().catch(error => {
      updates?.cancelInstall?.();
      lifecycleLog("quit.failed", { error: lifecycleError(error) });
      console.error("Cannot protect draft before quitting:", error);
    }).finally(() => { closeRequest = undefined; quitRequested = false; });
  };
  app.on("before-quit", beforeQuit);
  win.once("closed", () => {
    clearInterval(workspaceTimer);
    app.removeListener("before-quit", beforeQuit);
  });

  mainWindow.on("closed", () => {
    mainWindow = undefined;
    studioWindow = undefined;
  });
  if (!updates) {
    updates = await createUpdates({
      config,
      getStudio: () => studioWindow,
      session: desktopSession,
      showUpdateDialog: () => openUpdates(),
      beforeInstall: () => controller.prepareUpdate(),
    });
    updates.on("status", (status) => { if (status.phase !== "installing") {controller.updating = false;} });
  }
  presentation.attachUpdates(updates);
  for (const view of [studio.dashboard, studio.editor]) if (view) attachUpdateDialog(view.webContents);
  openUpdates = () => {
    if (presentation.mode === "island" && !win.isVisible()) {presentation.openUpdates();}
    else {updateDialogs.get(studio.webContents)();}
  };
  function buildMenu() {
    const checkForUpdatesItem = {
      id: "check-for-updates",
      label: t("Check for Updates…"),
      click: () => openUpdates(),
    };
    const menu = Menu.buildFromTemplate([
      ...(process.platform === "darwin"
        ? [
            {
              label: "Plasmic",
              submenu: [
                { role: "about", label: t("About Plasmic") },
                { type: "separator" },
                { role: "services", label: t("Services") },
                { type: "separator" },
                { role: "hide", label: t("Hide Plasmic") },
                { role: "hideOthers", label: t("Hide Others") },
                { role: "unhide", label: t("Show All") },
                { type: "separator" },
                { role: "quit", label: t("Quit Plasmic") },
              ],
            },
          ]
        : []),
      fileMenu({
        controller,
        workspace,
        session: desktopSession,
        getWindow: () => mainWindow,
        navigate: (url) => studioWindow.loadURL(url),
        dialog,
        refresh: scheduleMenuRebuild,
        state: menuState,
        t,
      }),
      {
        label: t("Edit"),
        submenu: [
          { role: "undo", label: t("Undo") },
          { role: "redo", label: t("Redo") },
          { type: "separator" },
          { role: "cut", label: t("Cut") },
          { role: "copy", label: t("Copy") },
          { role: "paste", label: t("Paste") },
          { role: "selectAll", label: t("Select All") },
        ],
      },
      viewMenu({
        controller,
        presentation,
        getStudioWindow: () => studioWindow,
        modes: MODES,
        closeActions: CLOSE_ACTIONS,
        isPackaged: app.isPackaged,
        platform: process.platform,
        dialog,
        editorViewState,
        onEditorViewState: setEditorViewState,
        t,
      }),
      {
        label: t("Window"),
        submenu: [
          { role: "minimize", label: t("Minimize") },
          { role: "zoom", label: t("Zoom") },
          ...(process.platform === "darwin"
            ? [
                { type: "separator" },
                { role: "front", label: t("Bring All to Front") },
              ]
            : []),
        ],
      },
      ...(process.platform !== "darwin"
        ? [{ label: t("Updates"), submenu: [checkForUpdatesItem] }]
        : []),
      ...(process.platform === "darwin"
        ? [
            {
              label: t("MCP"),
              submenu: [
                {
                  label: t("MCP connections"),
                  click: () => openMcpSettings(),
                },
              ],
            },
          ]
        : [{ label: t("MCP"), click: () => openMcpSettings() }]),
    ]);
    if (process.platform === "darwin") {
      menu.items[0].submenu.insert(1, new MenuItem(checkForUpdatesItem));
    }
    for (const item of menu.items) {
      if (!item.submenu) {
        continue;
      }
      item.submenu.on("menu-will-show", () => {
        openMenus++;
      });
      item.submenu.on("menu-will-close", () => {
        openMenus = Math.max(0, openMenus - 1);
        if (openMenus === 0 && pendingMenuRebuild && !win.isDestroyed()) {
          pendingMenuRebuild = false;
          buildMenu();
        }
      });
    }
    menu.getMenuItemById("desktop-file").submenu.on("menu-will-show", () => {
      void capture();
      void desktopLogin
        .noteActivity()
        .then(() => workspace.refreshRecent(desktopSession))
        .then((changed) => {
          if (changed && !win.isDestroyed()) {
            scheduleMenuRebuild();
          }
        })
        .catch((error) => {
          console.warn("Cannot refresh desktop workspace:", error.message);
        });
    });
    Menu.setApplicationMenu(menu);
  }
  const sessionReady = desktopLogin.noteActivity().catch((error) => {
    console.warn("Cannot restore desktop session:", error.message);
  });
  const startupUrl = workspace.lastUrl;
  const restore = workspace.projectId(startupUrl) ? {
    url: startupUrl,
    checked: sessionReady.then(async () => {
      const epoch = desktopIdentity.epoch;
      const url = await workspace.startupUrl(desktopSession, projectOpenLog.preflight, startupUrl);
      if (desktopIdentity.epoch !== epoch) workspace.clearStartupData();
      return url;
    }),
    finished: Promise.withResolvers(),
  } : undefined;
  restoringProject = restore;
  if (!restore) await sessionReady;
  buildMenu();
  const stopLocale = desktopI18n.subscribe(() => {
    buildMenu();
    if (!win.isDestroyed()) {
      for (const view of [studio.dashboard, studio.editor]) view?.webContents.send("desktop:ui-locale", desktopI18n.snapshot());
    }
  });
  win.once("closed", stopLocale);
  try {
    await studio.loadURL(startupUrl, restore?.checked);
  } catch (error) {
    // Session recovery can replace the first page before its load finishes.
    // Wait for that login navigation rather than treating it as a fatal startup.
    if (
      error.errno !== -3 ||
      (!unifiedAuth.navigation &&
        new URL(studioWindow.webContents.getURL()).pathname !== AUTH_PATH)
    ) {
      throw error;
    }
    await unifiedAuth.navigation;
  } finally {
    restore?.finished.resolve();
    if (restoringProject === restore) restoringProject = undefined;
  }
  await presentation.setMode(presentation.mode);
  void mcpGuide?.refresh();
  if (process.platform === "darwin") {
    await acknowledgeMacUpdate(app);
  }
  lifecycleLog("startup.ready", { mode: presentation.mode });
  return mainWindow;
}

function ensureDesktop() {
  if (!startingDesktop) {
    startingDesktop = startDesktop().finally(() => {
      startingDesktop = undefined;
    });
  }
  return startingDesktop;
}

function bootstrap() {
  const userData =
    process.env.PLASMIC_DESKTOP_PROFILE ||
    path.join(app.getPath("appData"), "Plasmic Desktop");
  lifecycleLog = createLifecycleLog(userData);
  lifecycleLog("process.start", { version: app.getVersion(), platform: process.platform, arch: process.arch });
  process.on("exit", code => lifecycleLog("process.exit", { code }));
  process.on("uncaughtExceptionMonitor", error => lifecycleLog("process.uncaught-exception", { error: lifecycleError(error) }));
  app.on("before-quit", () => lifecycleLog("quit.requested", { quitting, mode: presentation?.mode }));
  app.on("will-quit", () => lifecycleLog("quit.will-quit"));
  app.on("quit", (_event, code) => lifecycleLog("quit.completed", { code }));
  app.on("browser-window-created", (_event, win) => {
    const windowId = win.id;
    lifecycleLog("window.created", { windowId });
    for (const event of ["show", "hide", "closed", "unresponsive", "responsive"]) {
      win.on(event, () => lifecycleLog("window." + event, { windowId }));
    }
  });
  app.on("render-process-gone", (_event, contents, details) => lifecycleLog("renderer.gone", {
    contentsId: contents.id, reason: details.reason, code: details.exitCode,
  }));
  app.on("child-process-gone", (_event, details) => lifecycleLog("child.gone", {
    type: details.type, reason: details.reason, code: details.exitCode, serviceName: details.serviceName,
  }));
  const startupFailed = error => {
    lifecycleLog("startup.failed", { error: lifecycleError(error) });
    console.error("Desktop startup failed", error);
    try {
      dialog.showErrorBox(desktopI18n?.t("Error") ?? "Error", desktopI18n?.t("Could not start Plasmic.") ?? "Could not start Plasmic.");
    } catch (dialogError) {
      lifecycleLog("startup.error-dialog-failed", { error: lifecycleError(dialogError) });
    } finally {
      // Fatal startup cannot depend on initialized UI services or quit guards.
      lifecycleLog("process.exit-requested", { code: 1 });
      app.exit(1);
    }
  };
  const activationFailed = error => {
    lifecycleLog("activation.failed", { error: lifecycleError(error) });
    console.error("Desktop activation failed", error);
  };
  fs.mkdirSync(userData, { recursive: true });
  app.setPath("userData", userData);
  app.setPath("sessionData", userData);
  app.setName("Plasmic");
  if (!app.requestSingleInstanceLock()) {
    lifecycleLog("instance.lock-denied");
    app.quit();
  } else {
    lifecycleLog("instance.lock-acquired");
    const showDesktop = async () => {
      await app.whenReady();
      const win = startingDesktop ? await startingDesktop : mainWindow || (await ensureDesktop());
      await presentation.setMode(presentation.mode);
      void mcpGuide?.refresh();
      return win;
    };
    const handleAppCallback = async (url) => {
      if (!url.startsWith(APP_CALLBACK_URL + "?")) {
        return;
      }
      await showDesktop();
      unifiedAuth?.login.acceptCallback(url);
    };
    app.on("second-instance", (_event, argv) => {
      lifecycleLog("activation.second-instance", { mode: presentation?.mode, starting: !!startingDesktop });
      const callback = argv.find((value) =>
        value.startsWith("plasmic-desktop:"),
      );
      if (callback) {
        void handleAppCallback(callback).catch(activationFailed);
      } else {
        void showDesktop().catch(activationFailed);
      }
    });
    app.on("open-url", (event, url) => {
      if (!url.startsWith("plasmic-desktop:")) {
        return;
      }
      event.preventDefault();
      lifecycleLog("activation.open-url");
      void handleAppCallback(url).catch(activationFailed);
    });
    app
      .whenReady()
      .then(async () => {
        // Only the GUI instance holding the lock becomes a regular Dock app.
        app.setActivationPolicy?.("regular");
        await app.dock?.show();
        // Isolated profiles must not replace the user's system login handler.
        if (app.isPackaged && !process.env.PLASMIC_DESKTOP_PROFILE) {
          app.setAsDefaultProtocolClient("plasmic-desktop");
        }
        return ensureDesktop().then((win) => {
          const callback = process.argv.find((value) =>
            value.startsWith("plasmic-desktop:"),
          );
          if (callback) {
            void handleAppCallback(callback).catch(activationFailed);
          }
          return win;
        });
      })
      .catch(startupFailed);
    app.on("activate", () => {
      lifecycleLog("activation.activate", { mode: presentation?.mode, starting: !!startingDesktop });
      if (mainWindow && presentation) {
        if (!startingDesktop) {
          void presentation.setMode(presentation.mode).catch(activationFailed);
        }
      } else if (!mainWindow) {
        ensureDesktop().catch(startupFailed);
      }
    });
    app.on("window-all-closed", () => {
      lifecycleLog("window.all-closed", { quitting });
      if (process.platform !== "darwin") {
        app.quit();
      }
    });
  }
}
module.exports = { startDesktop, bootstrap };
