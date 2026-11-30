const { app, ipcMain, nativeImage } = require("electron");
const { randomUUID, createHash } = require("node:crypto");
const { EDITOR_METHODS, assertToolRouting } = require("./mcp-contract.cjs");
const { canvasFrames, renderCanvas, exportCanvas } = require("./canvas.cjs");
const { encodeImagePreview } = require("./image-preview.cjs");
const { managementResult } = require("./management-result.cjs");
const { editorOutput, editorOutputSchema } = require("./editor-output.cjs");
const { DesignReference } = require("./design-reference.cjs");
const { runPreview, previewFrame, previewError, interactiveCanvasTargetError } = require("./preview-runtime.cjs");
const { prototypeTools } = require("./prototype-mcp.cjs");
const { requiredContext, currentContext, assertContext, contextError } = require("./tool-context.cjs");
const { IslandActivity } = require("./island-activity.cjs");
const { AsyncLocalStorage } = require("node:async_hooks");
const { BackgroundWorker } = require("./background-worker.cjs");
const { uiError } = require("./ui-error.cjs");
const { performance } = require("node:perf_hooks");
const metadataStage = /^\[Desktop metadata\] ([a-f0-9-]{36}) (preload-received|page-received|context-requested|context-returned|page-replied|preload-replied)$/;
const OVERSEAS_TEMPLATE_ID = "pDf4kvKBxRRLAHnjbGRwGu";
const TEMPLATE_GATED_MUTATIONS = new Set(["createComponent", "insertHtml"]);
const buildIdentity = (build) => createHash("sha256").update(JSON.stringify(build)).digest("hex");
function validateResourceId(value, label) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("Invalid " + label);
  }
}
function resourceName(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("Name must be a non-empty string");
  }
  return value.trim();
}
class DesktopController {
  constructor(
    getStudio,
    config,
    waitForStartup = async () => {},
    prepareSession = async () => {},
    logMetadata,
  ) {
    this.getStudio = getStudio;
    this.config = config;
    this.waitForStartup = waitForStartup;
    this.prepareSession = prepareSession;
    this.logMetadata = logMetadata;
    this.activity = new IslandActivity();
    this.callerContext = new AsyncLocalStorage();
    this.signalContext = new AsyncLocalStorage();
    this.graphics = new BackgroundWorker({ name: "Plasmic Graphics" });
    this.cancellableReads = new Map();
    this.operations = this.activity.operations;
    this.pending = new Map();
    this.templateGates = new Map();
    this.queue = Promise.resolve();
    this.references = new DesignReference(app.getPath("userData"));
    this.receive = (event, id, result) => {
      const pending = this.pending.get(id);
      if (
        !pending ||
        event.sender !== pending.contents ||
        event.senderFrame !== event.sender.mainFrame
      ) {
        return;
      }
      clearTimeout(pending.timer);
      pending.finishTrace(result?.success === false ? "error" : "received");
      pending.cleanup();
      this.pending.delete(id);
      if (result?.success === false) {
        pending.reject(
          Object.assign(new Error(result.error?.message || "Editor command failed"), result.error?.operationExecuted === false ? { context: { code: "INVALID_TOOL_INPUT", operationExecuted: false } } : {}),
        );
      } else {
        pending.resolve(result);
      }
    };
    ipcMain.on("desktop:result", this.receive);
  }
  recordMetadataStage(contents, event) {
    if (!event.message.startsWith("[Desktop metadata] ") || event.frame !== contents.mainFrame) {
      return;
    }
    const match = metadataStage.exec(event.message);
    if (!match) return;
    const request = this.pending.get(match[1]);
    if (request?.contents === contents && request.trace) {
      request.trace.stages[match[2]] ??= Math.round(performance.now() - request.trace.start);
    }
  }
  templateState(caller = this.callerContext.getStore()) {
    const key = caller?.id || "default";
    let state = this.templateGates.get(key);
    if (!state) {
      state = {
        listed: false,
        searched: false,
        listedDevices: new Set(),
        publishedIds: new Set(),
        mobileTemplateIds: new Set(),
        openedIds: new Set(),
        inspectedIds: new Set(),
        inspectedPages: new Set(),
        recommendedMatchesByDevice: {
          mobile: [],
          desktop: [],
          responsive: [],
          all: [],
        },
        lastRecommendedDevice: null,
        overseasProjectIds: new Set(),
        mobileProjectIds: new Set(),
      };
      this.templateGates.set(key, state);
    }
    return state;
  }
  recordPublishedTemplates(entries) {
    const gate = this.templateState();
    gate.listed = true;
    for (const entry of entries) {
      if (!entry || !entry.published || !entry.id) continue;
      gate.publishedIds.add(entry.id);
      const device = entry.metadata?.device;
      if (device === "mobile" || device === "responsive") {
        gate.mobileTemplateIds.add(entry.id);
      }
    }
    return gate;
  }
  recordTemplateRead(raw, projectId) {
    if (!Array.isArray(raw?.results)) return;
    const gate = this.templateState();
    for (const item of raw.results) {
      if (!item || typeof item !== "object") continue;
      const targetId = typeof item.id === "string" ? item.id : projectId;
      if (!targetId) continue;
      const importsOverseas = Array.isArray(item.importedProjects) && item.importedProjects.some((imp) =>
        /overseas|海外/i.test(String(imp?.name || "")) || /plasmic-overseas/i.test(String(imp?.packageName || "")) || /plasmic-overseas/i.test(String(imp?.id || "")));
      const usesOverseas = (typeof item.name === "string" && item.name.startsWith("plasmic-overseas-"))
        || (typeof item.baseVariantTplTree === "string" && item.baseVariantTplTree.includes("plasmic-overseas-"))
        || (Array.isArray(item.components) && item.components.some((c) =>
          (typeof c?.name === "string" && c.name.startsWith("plasmic-overseas-"))
          || (typeof c?.baseVariantTplTree === "string" && c.baseVariantTplTree.includes("plasmic-overseas-"))));
      if (importsOverseas || usesOverseas) {
        gate.overseasProjectIds.add(targetId);
      }
      const hasMobilePageFrame = Array.isArray(item.pageFrames) && item.pageFrames.some((frame) =>
        typeof frame?.width === "number" && frame.width > 0 && frame.width <= 500);
      const hasMobileCanvasFrame = Array.isArray(item.canvases) && item.canvases.some((canvas) =>
        Array.isArray(canvas?.frames) && canvas.frames.some((frame) =>
          typeof frame?.width === "number" && frame.width > 0 && frame.width <= 500));
      if (hasMobilePageFrame || hasMobileCanvasFrame) {
        gate.mobileProjectIds.add(targetId);
      }
    }
  }
  assertTemplateGate(operations, projectId) {
    const gated = operations.filter((op) => op && TEMPLATE_GATED_MUTATIONS.has(op.name));
    if (!gated.length) return;
    const gate = this.templateState();
    const isMobileMutation = Boolean(projectId && gate.mobileProjectIds.has(projectId))
      || gated.some((op) => op.name === "createComponent"
        && /iphone|android|phone|mobile|pixel|galaxy/i.test(String(op.input?.preset || "")));
    if (!gate.listed && gate.openedIds.size === 0 && gate.inspectedIds.size === 0) {
      throw Object.assign(
        new Error("Check Template Center first with search_templates or list_templates before creating components/pages or inserting markup (see references/template-center.md). The requested operation was not executed."),
        {
          context: {
            code: "TEMPLATE_CHECK_REQUIRED",
            operationExecuted: false,
            recovery: [
              { tool: "search_templates", arguments: { query: "<page or section scenario>", device: isMobileMutation ? "mobile" : "desktop" } },
              { tool: "list_templates", arguments: {} },
            ],
          },
        },
      );
    }
    if (
      isMobileMutation &&
      gate.mobileTemplateIds.size > 0 &&
      !gate.listedDevices.has("mobile") &&
      !gate.listedDevices.has("responsive") &&
      ![...gate.mobileTemplateIds].some((id) => gate.inspectedIds.has(id) || gate.openedIds.has(id))
    ) {
      throw Object.assign(
        new Error("Search or inspect published mobile/responsive Template Center templates before creating mobile pages or inserting markup. The requested operation was not executed."),
        {
          context: {
            code: "MOBILE_TEMPLATE_CHECK_REQUIRED",
            operationExecuted: false,
            recovery: [{ tool: "search_templates", arguments: { query: "<mobile page scenario>", device: "mobile" } }],
          },
        },
      );
    }
    const targetDevice = isMobileMutation ? "mobile" : "desktop";
    const bucketMatches = gate.recommendedMatchesByDevice?.[targetDevice] || [];
    const responsiveMatches = gate.recommendedMatchesByDevice?.responsive || [];
    const deviceScopedMatches = bucketMatches.length ? bucketMatches : responsiveMatches;
    const activeRecommended = deviceScopedMatches.length
      ? deviceScopedMatches
      : (gate.lastRecommendedDevice
          ? gate.recommendedMatchesByDevice?.[gate.lastRecommendedDevice] || []
          : []);
    if (
      activeRecommended.length > 0 &&
      !activeRecommended.some((match) =>
        gate.inspectedPages.has(`${match.templateId}:${match.componentUuid}`) ||
        gate.openedIds.has(match.templateId),
      )
    ) {
      const top = activeRecommended[0];
      throw Object.assign(
        new Error(`Inspect a matched Template Center Page/Section (e.g. "${top.name}" in ${top.templateId}) with read_template before creating components/pages or inserting markup. The requested operation was not executed.`),
        {
          context: {
            code: "TEMPLATE_INSPECT_REQUIRED",
            operationExecuted: false,
            recovery: [{ tool: "read_template", arguments: { templateId: top.templateId, componentUuids: [top.componentUuid] } }],
          },
        },
      );
    }
    const insertsOverseas = gated.some((op) =>
      op.name === "insertHtml" && typeof op.input?.html === "string" && op.input.html.includes("plasmic-overseas-"));
    const createsOverseasPage = Boolean(projectId && gate.overseasProjectIds.has(projectId))
      && gated.some((op) => op.name === "createComponent" && (op.input?.type === undefined || op.input.type === "page"));
    if (
      (insertsOverseas || createsOverseasPage) &&
      gate.publishedIds.has(OVERSEAS_TEMPLATE_ID) &&
      !gate.openedIds.has(OVERSEAS_TEMPLATE_ID) &&
      !gate.inspectedIds.has(OVERSEAS_TEMPLATE_ID)
    ) {
      throw Object.assign(
        new Error(`Inspect the published 海外 O 端 Template Center canvas (${OVERSEAS_TEMPLATE_ID}) with read_template or open_template before creating Overseas admin pages or inserting Overseas layout components (see references/template-center.md). The requested operation was not executed.`),
        {
          context: {
            code: "OVERSEAS_TEMPLATE_REQUIRED",
            operationExecuted: false,
            recovery: [
              { tool: "open_template", arguments: { templateId: OVERSEAS_TEMPLATE_ID } },
              { tool: "read_template", arguments: { templateId: OVERSEAS_TEMPLATE_ID } },
            ],
          },
        },
      );
    }
    const createsPage = gated.some((op) =>
      op.name === "createComponent" && (op.input?.type === undefined || op.input.type === "page"));
    if (
      createsPage &&
      gate.publishedIds.size > 0 &&
      !gate.searched &&
      gate.inspectedIds.size === 0 &&
      gate.openedIds.size === 0
    ) {
      throw Object.assign(
        new Error("Search Template Center with search_templates before creating a new page when published templates exist (see references/template-center.md). The requested operation was not executed."),
        {
          context: {
            code: "TEMPLATE_SEARCH_REQUIRED",
            operationExecuted: false,
            recovery: [{ tool: "search_templates", arguments: { query: "<page scenario>", device: isMobileMutation ? "mobile" : "desktop" } }],
          },
        },
      );
    }
  }
  clearCallerActivity(callerId) {
    this.templateGates.delete(callerId);
    const window = this.getStudio();
    if (window && !window.window.isDestroyed()) {
      window.webContents.send("desktop:caller-disconnected", { callerId });
    }
  }
  invoke(method, input = {}, timeout = 600000) {
    const signal = this.signalContext.getStore();
    signal?.throwIfAborted();
    const window = this.getStudio();
    if (!window || window.window.isDestroyed()) {
      throw new Error("Open the desktop editor window");
    }
    const contents = window.webContents;
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const cancel = () => {
        if (!contents.isDestroyed()) contents.send("desktop:cancel", { id });
      };
      const trace = method === "metadata" && this.logMetadata
        ? { start: performance.now(), visible: window.window.isVisible(), stages: {} }
        : undefined;
      const finishTrace = (outcome) => {
        if (trace) {
          this.logMetadata("editor.metadata", {
            id, visible: trace.visible, outcome,
            durationMs: Math.round(performance.now() - trace.start),
            stages: trace.stages,
          });
        }
      };
      const cleanup = () => signal?.removeEventListener("abort", cancel);
      const timer = setTimeout(() => {
        finishTrace("timeout");
        cancel();
        cleanup();
        this.pending.delete(id);
        reject(
          new Error(
            "Editor command timed out: " +
              method +
              (method === "beginCanvasInspection"
                ? ". For get_screenshot or snapshot_layout, focus the target artboard in the editor with execute navigate or navigateCanvas, then retry with that frameUuid and liveCanvas:true. Keep the original artboard screenshot or layout options. If Preview is open, close it explicitly before using the live editor canvas."
                : ""),
          ),
        );
      }, timeout);
      this.pending.set(id, { contents, timer, resolve, reject, cleanup, cancel, trace, finishTrace });
      contents.send("desktop:invoke", { id, method, input, caller: this.callerContext.getStore() });
      if (this.pending.has(id)) {
        signal?.addEventListener("abort", cancel, { once: true });
        if (signal?.aborted) cancel();
      }
    });
  }
  async editor(name, input = {}) {
    if (!EDITOR_METHODS.includes(name)) {
      throw new Error("Unknown editor operation");
    }
    const result = await this.invoke(name, input);
    if (!result?.success) {
      throw new Error("Invalid editor response");
    }
    try {
      return JSON.parse(result.output);
    } catch {
      return { output: result.output };
    }
  }
  async state(toolNames = []) {
    const win = this.getStudio();
    if (!win || win.window.isDestroyed()) {
      return { running: true, windowOpen: false, ready: false };
    }
    let metadata = { ready: false, tools: {} };
    const url = new URL(win.webContents.getURL() || "about:blank");
    if (
      !win.webContents.isLoadingMainFrame() &&
      url.origin === this.config.studioOrigin &&
      url.pathname !== "/desktop/unified-login"
    ) {
      metadata = await this.invoke("metadata", { toolNames }, 3000);
    }
    return {
      running: true,
      windowOpen: true,
      version: require("../package.json").version,
      build: require("../renderer/desktop-assets.json").build,
      url: url.toString(),
      orgId: url.pathname.match(/^\/orgs\/([^/]+)/)?.[1] || null,
      workspaceId: url.pathname.match(/^\/workspaces\/([^/]+)/)?.[1] || null,
      projectId: url.pathname.match(/^\/projects\/([^/]+)/)?.[1] || null,
      ready: metadata.ready,
      editorTools: metadata.tools,
      availableEditorTools: metadata.availableEditorTools || [],
      editorContext: metadata.editorContext ?? null,
      operations: [...this.operations.values()].filter((operation) => operation.kind),
    };
  }
  async ready() {
    const end = Date.now() + 120000;
    while (Date.now() < end) {
      const win = this.getStudio();
      if (!win || win.window.isDestroyed()) {
        throw new Error("Open the desktop editor window");
      }
      if (win.webContents.isLoadingMainFrame()) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        continue;
      }
      if (
        win.webContents.getURL().includes("/login") ||
        new URL(win.webContents.getURL()).pathname === "/desktop/unified-login"
      ) {
        throw new Error("Sign in to Plasmic first");
      }
      try {
        const metadata = await this.invoke("metadata", { toolNames: [] }, 2000);
        if (metadata.ready) {
          return metadata;
        }
      } catch (error) {
        if (!error.message.includes("timed out")) {
          throw error;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error("Design did not become ready");
  }
  async requestStudio(path, body, signal, method = body === undefined ? "GET" : "POST") {
    const response = await this.getStudio().webContents.session.fetch(
      this.config.studioOrigin + path,
      {
        // Native API requests share the renderer's session restoration.
        credentials: "include",
        redirect: "manual",
        ...(signal ? { signal } : {}),
        method,
        headers: {
          Accept: "application/json",
          ...(body === undefined
            ? {}
            : {
                "Content-Type": "application/json",
                Origin: this.config.studioOrigin,
              }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    if (!response.ok) {
      throw Object.assign(
        new Error(
          "NAS request failed: HTTP " +
            response.status +
            (response.status === 401 ||
            (response.status >= 300 && response.status < 400)
              ? "; sign in to Plasmic first"
              : response.status === 403
                ? "; access denied"
                : ""),
        ),
        { status: response.status },
      );
    }
    return response.json();
  }
  async getProject(projectId) {
    validateResourceId(projectId, "projectId");
    const url = new URL("/api/v1/projects", this.config.studioOrigin);
    url.searchParams.set("query", JSON.stringify("byIds"));
    url.searchParams.set("projectIds", JSON.stringify([projectId]));
    const result = await this.requestStudio(url.pathname + url.search);
    const project = result.projects.find((item) => item.id === projectId);
    if (!project) throw new Error("Project not found or inaccessible: " + projectId);
    return managementResult({ project });
  }
  async saveBeforeNavigation(state) {
    if (state.ready) {
      const identity = await this.editor("identify", {
        model: "unknown",
        client: "plasmic-desktop-mcp",
        skill: "plasmic",
      });
      if (identity.canEdit) {
        await this.editor("save");
      }
    }
  }
  referenceUrl(source) {
    if (typeof source !== "string" || !source.trim()) throw new Error("Load an explicit external HTTP(S) reference URL through reference_browser load_page first");
    const url = new URL(source);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("Reference browsing requires an external HTTP(S) URL");
    if (url.origin === this.config.studioOrigin) throw new Error("Reference source must be external to Studio; use the authenticated preview tool for runtime inspection.");
    return url.href;
  }
  async requireReferenceEditor() {
    await this.checkContext("import_reference", {});
  }
  async checkContext(method, input) {
    const required = requiredContext(method, input);
    if (!required) return;
    let state;
    try { state = await this.state(); }
    catch (error) {
      const url = this.getStudio()?.webContents?.getURL?.();
      const projectId = url ? new URL(url).pathname.match(/^\/projects\/([^/]+)/)?.[1] : null;
      throw contextError(required, currentContext({ ready: false, projectId, url }, this.config.studioOrigin),
        "Cannot verify tool execution context: " + error.message);
    }
    const url = state.url || this.getStudio()?.webContents?.getURL?.();
    const snapshot = { ...state, ...(url ? { url } : {}) };
    return assertContext(required, snapshot, this.config.studioOrigin);
  }
  dispatch(method, input, caller, signal) {
    if (this.updating) return Promise.reject(uiError("Plasmic is restarting to install an update. Retry after it reopens."));
    if (!input || typeof input !== "object" || Array.isArray(input)) return Promise.reject(new Error("Arguments must be an object"));
    try { assertToolRouting(method, input); } catch (error) { return Promise.reject(error); }
    if (method === "cancel_operation") {
      const request = this.cancellableReads.get(input.operationId);
      if (!caller?.id || !request || request.callerId !== caller.id) {
        return Promise.reject(new Error("No cancellable inspection or export for this caller and operation ID"));
      }
      request.controller.abort();
      return Promise.resolve({ operationId: input.operationId, cancellationRequested: true });
    }
    const id = randomUUID();
    if (caller?.id && ["get_screenshot", "snapshot_layout", "export_design", "export_pages"].includes(method)) {
      const controller = new AbortController();
      this.cancellableReads.set(id, { callerId: caller.id, controller });
      signal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    }
    this.activity.enqueue(id, method, input, caller);
    const run = () => this.signalContext.run(signal, () => this.callerContext.run(caller, async () => {
      this.activity.start(id);
      let failure;
      try {
        signal?.throwIfAborted();
        if (method === "report_task") {
          const state = await this.state();
          const context = currentContext(state, this.config.studioOrigin);
          if (context.surface !== "editor" || !context.ready || context.sessionProjectId || context.routeProjectId || context.projectId !== input.projectId) throw new Error("The task project is not open");
          return this.activity.reportTask(input, context.sessionId);
        }
        if (["get_app_state", "get_build_info", "get_image_service_status"].includes(method)) return await this.execute(method, input);
        await this.prepareSession();
        if (!["list_projects", "search_stock_images", "generate_image", "browser", "reference_browser", "import_reference", "design_reference", "capture_browser", "make_vector", "vectorize_image"].includes(method)) await this.waitForStartup();
        const context = await this.checkContext(method, input);
        this.activity.bind(id, context, this.getStudio()?.webContents?.getURL?.());
        signal?.throwIfAborted();
        return await this.execute(method, input, context);
      } catch (error) {
        failure = error;
        if (method === "preview" || (method === "execute" && input?.name === "preview")) {
          failure = previewError(error, input, { phase: "controller" });
          throw failure;
        }
        throw error;
      } finally {
        this.cancellableReads.delete(id);
        this.activity.finish(id, failure);
      }
    }));
    if (
      [
        "report_task",
        "get_app_state",
        "get_build_info",
        "get_image_service_status",
        "get_org",
        "get_workspace",
        "get_project",
        "list_orgs",
        "list_workspaces",
        "list_projects",
        "list_templates",
        "search_templates",
        "read_template",
        "search_stock_images",
        "generate_image",
      ].includes(method) ||
      method === "design_reference" ||
      (["make_vector", "vectorize_image"].includes(method) &&
        !input?.componentUuid)
    ) {
      return run();
    }
    const result = this.queue.then(run, run);
    this.queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  async prepareUpdate() {
    this.updating = true;
    try {
      // Stop accepting new calls and drain the complete group, including parallel resources.
      if (this.operations.size) await new Promise((resolve) => {
        const stop = this.activity.subscribe(() => { if (!this.operations.size) { stop(); resolve(); } });
      });
      let state = await this.state();
      if (!state.projectId) return;
      if (!state.ready) throw uiError("The current design is not ready. Wait for it to load before installing the update.");
      if (state.editorContext?.mode === "preview") {
        await this.execute("preview", { action: "close" });
        state = await this.state();
        if (!state.ready) throw uiError("The current design is not ready. Wait for it to load before installing the update.");
      }
      await this.saveBeforeNavigation(state);
    } catch (error) { this.updating = false; throw error; }
  }
  async execute(method, input, context) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new Error("Arguments must be an object");
    }
    if (["get_org", "list_orgs", "create_org", "create_workspace", "get_workspace", "list_workspaces", "create_project", "get_project", "list_projects", "list_templates", "search_templates", "read_template", "rename_project", "move_project", "clone_project"].includes(method)
      && Object.hasOwn(input, "view")) {
      throw new Error("Management tools return resource identities only; view is not supported");
    }
    if (method === "get_build_info") {
      const build = require("../renderer/desktop-assets.json").build;
      const fields = ["kind", "revision", "dirty", "builtAt", "sourceHash", "rendererHash", "desktopHash"];
      return { version: require("../package.json").version, buildId: buildIdentity(build),
        build: Object.fromEntries(fields.filter((key) => Object.hasOwn(build, key)).map((key) => [key, build[key]])) };
    }
    if (method === "get_image_service_status") return require("./image-service.cjs").imageServiceStatus(app.getPath("userData"));
    if (method === "get_app_state") {
      const { toolNames = [], schemaView = "input", view = "status" } = input;
      if (!["status", "tools"].includes(view)) throw new Error("Invalid app state view");
      if (!["input", "full"].includes(schemaView)) throw new Error("schemaView must be input or full");
      if (toolNames !== undefined && (!Array.isArray(toolNames) ||
          toolNames.some((name) => typeof name !== "string" || !name) ||
          new Set(toolNames).size !== toolNames.length)) {
        throw new Error("toolNames must be an array of distinct nonempty strings");
      }
      const state = await this.state(toolNames.filter((name) => name !== "executeBatch" || schemaView === "full"));
      if (toolNames.length && !state.ready) throw contextError({ surface: "editor" }, currentContext(state, this.config.studioOrigin), "Open the intended design before requesting editor contracts");
      const availableEditorTools = (state.availableEditorTools || []).filter((name) => EDITOR_METHODS.includes(name));
      for (const name of toolNames) {
        if (!availableEditorTools.includes(name)) {
          throw new Error(`Editor schema unavailable: ${name}`);
        }
      }
      const contracts = Object.fromEntries(toolNames.map((name) => {
          if (name === "executeBatch" && schemaView === "input") return [name, { mcpTool: "execute_batch" }];
          const { outputSchema, ...contract } = state.editorTools[name];
          return [name, schemaView === "full" ? { ...contract, outputSchema: editorOutputSchema(name, outputSchema) } : contract];
        }));
      const pick = (value, keys) => Object.fromEntries(keys.filter((key) => Object.hasOwn(value, key)).map((key) => [key, value[key]]));
      const identity = { ...pick(state, ["ready", "version", "orgId", "workspaceId", "projectId"]),
        context: currentContext(state, this.config.studioOrigin),
        ...(state.build ? { buildId: buildIdentity(state.build) } : {}),
        ...(state.editorContext ? { editorContext: pick(state.editorContext, ["branchId", "sessionId"]) } : {}),
      };
      if (toolNames.length || view === "tools") return {
        ...identity,
        runtimeCapabilities: Object.fromEntries(prototypeTools.map((tool) => [tool.name, tool.inputSchema.properties.action.enum])),
        ...(toolNames.length ? { editorTools: contracts } : { availableEditorTools }),
      };
      return {
        ...identity, ...pick(state, ["running", "windowOpen"]),
        ...(state.editorContext ? { editorContext: pick(state.editorContext, ["projectName", "publishedTemplateVersion", "branchId", "sessionId", "revision", "changeCounter", "componentUuid", "frameUuid", "selectedElementUuids", "mode", "canEdit", "previewContext"]) } : {}),
        ...(state.operations?.length ? { operations: state.operations } : {}),
      };
    }
    const win = this.getStudio();
    if (!win || win.window.isDestroyed()) {
      throw new Error("Open the desktop editor window");
    }
    if (method === "design_reference") return this.references.read(input);
    if (method === "preview") {
      const diagnostics = { phase: "validation", operationExecuted: false };
      try {
      const allowed = { open: ["componentUuid", "width", "height"], close: [], back: [], forward: [], refresh: [], state: [], snapshot: ["scopeRef", "offset", "limit", "textOffset", "textLimit"], click: ["ref"], hover: ["ref"], fill: ["ref", "value"], select: ["ref", "value"], press: ["ref", "key"], scroll: ["ref", "x", "y"], screenshot: ["scopeRef", "fullResolution"], assert: ["scopeRef", "checks", "timeoutMs"] };
      const transition = ["open", "close", "back", "forward", "refresh"].includes(input.action);
      if (!Object.hasOwn(allowed, input.action) || Object.keys(input).some((key) => key !== "action" && !(key === "frameUuid" && !transition) && !allowed[input.action].includes(key))) throw new Error("Invalid parameters for Preview action");
      if (input.frameUuid !== undefined && (typeof input.frameUuid !== "string" || !input.frameUuid.trim())) throw new Error("frameUuid must be a non-empty artboard ID");
      if (input.scopeRef !== undefined && (typeof input.scopeRef !== "string" || !input.scopeRef.trim())) throw new Error("scopeRef must be a non-empty Preview snapshot ref");
      if (["click", "hover", "fill", "select", "press"].includes(input.action) && !input.ref) throw new Error("Preview interaction requires a current snapshot ref");
      if (["fill", "select"].includes(input.action) && typeof input.value !== "string") throw new Error("Preview input requires a value string");
      if (input.action === "press" && !input.key) throw new Error("Preview press requires key");
      if (input.action === "assert" && !input.checks?.length) throw new Error("Preview assert requires checks");
      const before = await this.editor("getEditorContext");
      diagnostics.editorContext = before;
      if (input.frameUuid && before.previewKind !== "interactive") {
        const actual = currentContext({ ready: true, projectId: before.projectId, editorContext: before, url: win.webContents.getURL() }, this.config.studioOrigin);
        throw contextError(requiredContext("preview", input), actual, "Enable canvas interaction before targeting a frameUuid.");
      }
      if (input.frameUuid && before.editorView?.arenaType === "custom") {
        const { results } = await this.editor("read", { fields: ["canvases"] });
        const canvas = results?.[0]?.canvases?.find(canvas => canvas.name === before.editorView.arenaId);
        if (!canvas?.frames.some(frame => frame.uuid === input.frameUuid)) throw interactiveCanvasTargetError(input.frameUuid);
      } else if (input.frameUuid && before.frameUuid !== input.frameUuid) {
        throw interactiveCanvasTargetError(input.frameUuid);
      }
      let result;
      if (transition) {
        const { action, componentUuid, width, height } = input;
        diagnostics.phase = "transition"; diagnostics.operationExecuted = null;
        result = await this.editor("preview", { action, ...(componentUuid ? { componentUuid } : {}), ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}) });
        diagnostics.operationExecuted = true;
        if (input.action !== "close") {
          diagnostics.phase = "frame-discovery";
          const { layout } = await previewFrame(win, result.componentUuid);
          result = { ...result, ready: layout.rootReady ?? layout.ready, runtime: layout.runtime };
        }
      } else {
        if (input.action === "state" && (before.mode !== "preview" || (!before.previewContext?.componentUuid && before.previewKind !== "interactive"))) result = { ready: false };
        else result = await runPreview(win, input, before,
          AbortSignal.any([AbortSignal.timeout(30000), ...[this.signalContext.getStore()].filter(Boolean)]),
          this.callerContext.getStore());
      }
      diagnostics.phase = "context-read";
      if (input.action !== "state") diagnostics.operationExecuted = true;
      const after = await this.editor("getEditorContext");
      if (input.frameUuid && (before.editorView?.arenaId !== after.editorView?.arenaId || before.editorView?.arenaType !== after.editorView?.arenaType)) {
        throw new Error("The active canvas changed during the operation. Check the current canvas before retrying.");
      }
      // An autosave already in flight can advance revision without a model edit.
      if (["projectId", "branchId", "sessionId", "changeCounter"].some((key) => before[key] !== after[key])) throw new Error("Preview operation changed the saved design/session; inspect the model before continuing");
      const actual = currentContext({ ready: true, projectId: after.projectId, editorContext: after, url: win.webContents?.getURL?.() }, this.config.studioOrigin);
      if (["open", "close"].includes(input.action) && (actual.surface !== "editor" || actual.routeProjectId || actual.sessionProjectId || actual.mode !== (input.action === "close" ? "edit" : "preview"))) {
        throw contextError({ surface: "editor", mode: input.action === "close" ? "edit" : "preview" },
          actual,
          "Preview transition did not reach the requested mode; inspect current state before retrying", null);
      }
      return { ...result,
        canGoBack: after.previewContext?.canGoBack ?? false,
        canGoForward: after.previewContext?.canGoForward ?? false,
        ...(input.action === "close" ? { view: after.editorView ?? null } : {}),
        context: Object.fromEntries(["projectId", "branchId", "sessionId", "revision", "changeCounter", "componentUuid", "frameUuid", "mode", "previewKind", "previewContext"].map((key) => [key, after[key]])) };
      } catch (error) {
        throw previewError(error, input, diagnostics);
      }
    }
    if (method === "get_org") {
      validateResourceId(input.orgId, "orgId");
      return managementResult(await this.requestStudio("/api/v1/teams/" + input.orgId));
    }
    if (method === "list_orgs") {
      const query =
        input.query === undefined
          ? undefined
          : resourceName(input.query).toLowerCase();
      const result = await this.requestStudio("/api/v1/teams");
      if (query !== undefined) {
        const teams = result.teams.filter((team) =>
          team.name.toLowerCase().includes(query),
        );
        return managementResult({
          ...result,
          teams,
        });
      }
      return managementResult(result);
    }
    if (method === "create_org") {
      return managementResult(await this.requestStudio("/api/v1/teams", {
        name: resourceName(input.name),
      }));
    }
    if (method === "create_workspace") {
      validateResourceId(input.orgId, "orgId");
      if (
        input.description !== undefined &&
        typeof input.description !== "string"
      ) {
        throw new Error("Description must be a string");
      }
      const result = await this.requestStudio("/api/v1/workspaces", {
        teamId: input.orgId,
        name: resourceName(input.name),
        description: input.description,
      });
      if (result.paywall !== "pass") {
        throw new Error(
          "Cannot create workspace: plan restriction (" +
            result.paywall +
            (result.description ? ": " + result.description : "") +
            ")",
        );
      }
      return managementResult(result.response);
    }
    if (method === "list_workspaces") {
      if (input.orgId !== undefined) {
        validateResourceId(input.orgId, "orgId");
        return managementResult(await this.requestStudio(
          "/api/v1/teams/" + input.orgId + "/workspaces",
        ));
      }
      return managementResult(await this.requestStudio("/api/v1/workspaces"));
    }
    if (method === "create_project") {
      if (input.workspaceId !== undefined) {
        validateResourceId(input.workspaceId, "workspaceId");
      }
      return managementResult(await this.requestStudio("/api/v1/projects", {
        name: resourceName(input.name),
        workspaceId: input.workspaceId,
      }));
    }
    if (method === "get_workspace") {
      validateResourceId(input.workspaceId, "workspaceId");
      return managementResult(await this.requestStudio("/api/v1/workspaces/" + input.workspaceId));
    }
    if (method === "get_project") return this.getProject(input.projectId);
    if (["rename_project", "move_project", "clone_project"].includes(method)) {
      validateResourceId(input.projectId, "projectId");
      const cloning = method === "clone_project";
      const body = {};
      if (method === "rename_project" || cloning && input.name !== undefined) body.name = resourceName(input.name);
      if (method === "move_project" || cloning && input.workspaceId !== undefined) {
        validateResourceId(input.workspaceId, "workspaceId");
        body.workspaceId = input.workspaceId;
      }
      const activeUrl = win.webContents.getURL();
      const active = new URL(activeUrl).pathname.match(/^\/projects\/([^/]+)/)?.[1] === input.projectId;
      let operationExecuted = false;
      let projectId = cloning ? undefined : input.projectId;
      try {
        if (active) {
          const state = await this.state([]);
          assertContext({ surface: "editor" }, state, this.config.studioOrigin);
          if (state.projectId !== input.projectId || state.url !== activeUrl) {
            throw contextError({ surface: "editor", projectId: input.projectId }, currentContext(state, this.config.studioOrigin),
              "The active project changed before it could be saved; inspect current state before retrying");
          }
          await this.saveBeforeNavigation(state);
        }
        // A transport failure can leave the outcome unknown. Only a platform
        // response establishes whether the mutation committed or rolled back.
        operationExecuted = null;
        const result = await this.requestStudio(
          "/api/v1/projects/" + input.projectId + (cloning ? "/clone" : ""),
          body, undefined, cloning ? "POST" : "PUT",
        );
        if (!cloning && result.paywall !== "pass") {
          if (!["upsell", "requireTeam"].includes(result.paywall)) throw new Error("Invalid project update response; check project identity before retrying");
          operationExecuted = false;
          throw new Error("Cannot " + (method === "move_project" ? "move" : "rename") + " project: plan restriction (" + result.paywall +
            (result.description ? ": " + result.description : "") + ")");
        }
        operationExecuted = true;
        let identity;
        if (cloning) {
          projectId = result.projectId;
          identity = await this.getProject(projectId);
        } else {
          if (result.response?.project?.id !== input.projectId) throw new Error("Project update returned an unexpected identity; check the project before retrying");
          identity = managementResult(result.response);
          if (active && win.webContents.getURL() === activeUrl) await win.loadURL(activeUrl);
        }
        return identity;
      } catch (error) {
        error.context = { ...error.context, operationExecuted,
          recovery: error.context?.recovery ?? (projectId ? [{ tool: "get_project", arguments: { projectId } }]
            : [{ tool: "list_projects", arguments: input.workspaceId ? { workspaceId: input.workspaceId } : {} }]),
        };
        throw error;
      }
    }
    if (method === "open_org" || method === "open_workspace") {
      const isOrg = method === "open_org";
      const key = isOrg ? "orgId" : "workspaceId";
      const id = input[key];
      validateResourceId(id, key);
      await this.requestStudio(
        isOrg
          ? "/api/v1/teams/" + id + "/workspaces"
          : "/api/v1/workspaces/" + id,
      );
      const url =
        this.config.studioOrigin + (isOrg ? "/orgs/" : "/workspaces/") + id;
      const state = await this.state([]);
      if (state.url !== url) {
        await this.saveBeforeNavigation(state);
        await win.loadURL(url);
      }
      if (win.webContents.getURL() !== url) {
        throw new Error(
          "The requested " +
            (isOrg ? "organization" : "workspace") +
            " page did not open",
        );
      }
      return { opened: true, [key]: id, url };
    }
    if (method === "list_projects") {
      const url = new URL("/api/v1/projects", this.config.studioOrigin);
      url.searchParams.set(
        "query",
        JSON.stringify(input.workspaceId === undefined ? "all" : "byWorkspace"),
      );
      if (input.workspaceId !== undefined) {
        validateResourceId(input.workspaceId, "workspaceId");
        url.searchParams.set("workspaceId", JSON.stringify(input.workspaceId));
      }
      return managementResult(await this.requestStudio(url.pathname + url.search));
    }
    if (method === "list_templates") {
      const query =
        input.query === undefined
          ? undefined
          : resourceName(input.query).toLowerCase();
      const category =
        input.category === undefined
          ? undefined
          : resourceName(input.category).toLowerCase();
      if (input.kind !== undefined && !["page", "section"].includes(input.kind)) {
        throw new Error("Invalid template kind");
      }
      if (
        input.device !== undefined &&
        !["mobile", "desktop", "responsive"].includes(input.device)
      ) {
        throw new Error("Invalid template device");
      }
      const catalog = await this.requestStudio("/api/v1/template-center");
      const allEntries = Array.isArray(catalog?.templates) ? catalog.templates : [];
      const gate = this.recordPublishedTemplates(allEntries);
      if (input.device) gate.listedDevices.add(input.device);
      const templates = allEntries
        .filter((entry) => entry && entry.published)
        .filter((entry) => {
          const meta = entry.metadata || {};
          if (input.kind && meta.kind !== input.kind) return false;
          if (input.device && meta.device !== input.device) return false;
          if (category !== undefined && String(meta.category || "").toLowerCase() !== category) return false;
          if (query !== undefined) {
            const haystack = [
              entry.id,
              meta.name,
              meta.description,
              meta.category,
              ...(Array.isArray(entry.published?.libraries) ? entry.published.libraries : []),
            ]
              .filter(Boolean)
              .join("\n")
              .toLowerCase();
            if (!haystack.includes(query)) return false;
          }
          return true;
        })
        .map((entry) => ({
          templateId: entry.id,
          name: entry.metadata?.name ?? null,
          description: entry.metadata?.description ?? "",
          kind: entry.metadata?.kind ?? null,
          device: entry.metadata?.device ?? null,
          category: entry.metadata?.category ?? "",
          version: entry.published?.version ?? null,
          publishedAt: entry.published?.publishedAt ?? null,
          libraries: Array.isArray(entry.published?.libraries) ? entry.published.libraries : [],
        }));
      return { templates };
    }
    if (method === "search_templates") {
      const query =
        input.query === undefined ? undefined : resourceName(input.query);
      const category =
        input.category === undefined ? undefined : resourceName(input.category);
      if (input.kind !== undefined && !["page", "section"].includes(input.kind)) {
        throw new Error("Invalid template kind");
      }
      if (
        input.device !== undefined &&
        !["mobile", "desktop", "responsive"].includes(input.device)
      ) {
        throw new Error("Invalid template device");
      }
      if (
        input.libraries !== undefined &&
        (!Array.isArray(input.libraries) || input.libraries.some((lib) => typeof lib !== "string" || !lib.trim()))
      ) {
        throw new Error("Invalid template libraries");
      }
      if (
        input.limit !== undefined &&
        (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 30)
      ) {
        throw new Error("Invalid template limit");
      }
      const body = {
        ...(query !== undefined ? { query } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.device !== undefined ? { device: input.device } : {}),
        ...(category !== undefined ? { category } : {}),
        ...(input.libraries !== undefined ? { libraries: input.libraries.map((lib) => lib.trim()) } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      };
      let result;
      let fallback = false;
      try {
        result = await this.requestStudio("/api/v1/template-center/search", body, undefined, "POST");
      } catch (error) {
        if (
          error?.status === 404 ||
          error?.status === 405 ||
          error?.status === 501 ||
          /HTTP (404|405|501)\b/.test(String(error?.message || ""))
        ) {
          fallback = true;
          result = await this.requestStudio("/api/v1/template-center");
        } else {
          throw error;
        }
      }
      const allEntries = Array.isArray(result?.templates) ? result.templates : [];
      const gate = this.recordPublishedTemplates(allEntries);
      gate.searched = true;
      if (input.device) gate.listedDevices.add(input.device);
      const mapTemplate = (entry) => ({
        templateId: entry.id,
        name: entry.metadata?.name ?? null,
        description: entry.metadata?.description ?? "",
        kind: entry.metadata?.kind ?? null,
        device: entry.metadata?.device ?? null,
        category: entry.metadata?.category ?? "",
        version: entry.published?.version ?? null,
        publishedAt: entry.published?.publishedAt ?? null,
        libraries: Array.isArray(entry.published?.libraries) ? entry.published.libraries : [],
      });
      if (fallback) {
        const lowerQuery = query?.toLowerCase();
        const lowerCategory = category?.toLowerCase();
        const templates = allEntries
          .filter((entry) => entry && entry.published)
          .filter((entry) => {
            const meta = entry.metadata || {};
            if (input.kind && meta.kind !== input.kind) return false;
            if (input.device) {
              if (input.device === "mobile" && meta.device !== "mobile" && meta.device !== "responsive") return false;
              if (input.device === "desktop" && meta.device !== "desktop" && meta.device !== "responsive") return false;
              if (input.device === "responsive" && meta.device !== "responsive") return false;
            }
            if (lowerCategory !== undefined && String(meta.category || "").toLowerCase() !== lowerCategory) return false;
            if (lowerQuery !== undefined) {
              const haystack = [
                entry.id,
                meta.name,
                meta.description,
                meta.category,
                ...(Array.isArray(entry.published?.libraries) ? entry.published.libraries : []),
              ]
                .filter(Boolean)
                .join("\n")
                .toLowerCase();
              if (!haystack.includes(lowerQuery)) return false;
            }
            return true;
          })
          .map(mapTemplate);
        const deviceBucket = input.device || "all";
        gate.recommendedMatchesByDevice[deviceBucket] = [];
        return {
          status: "fallback-catalog",
          indexed: 0,
          total: templates.length,
          matches: [],
          templates,
        };
      }
      const matches = Array.isArray(result?.matches) ? result.matches : [];
      const recommended = matches
        .filter((match) => match && match.templateId && match.componentUuid && (!query || (Array.isArray(match.matchedBy) && match.matchedBy.length > 0) || (typeof match.similarity === "number" && match.similarity >= 0.65)))
        .slice(0, 5);
      const deviceBucket = input.device || recommended[0]?.device || "all";
      gate.recommendedMatchesByDevice[deviceBucket] = recommended;
      if (recommended.length > 0) {
        gate.lastRecommendedDevice = deviceBucket;
      } else if (gate.lastRecommendedDevice === deviceBucket) {
        gate.lastRecommendedDevice = null;
      }
      return {
        status: result?.status ?? "completed",
        indexed: result?.indexed ?? matches.length,
        total: result?.total ?? matches.length,
        matches,
        ...(Array.isArray(result?.fallbackMatches) && result.fallbackMatches.length ? { fallbackMatches: result.fallbackMatches } : {}),
        templates: allEntries
          .filter((entry) => entry && entry.published)
          .map(mapTemplate),
      };
    }
    if (method === "read_template") {
      const { templateId } = input;
      validateResourceId(templateId, "templateId");
      const validateList = (value, label) => {
        if (value === undefined) return undefined;
        if (!Array.isArray(value) || value.length === 0 || value.length > 10 || value.some((v) => typeof v !== "string" || !v.trim())) {
          throw new Error("Invalid " + label);
        }
        return value.map((v) => v.trim());
      };
      const componentUuids = validateList(input.componentUuids, "componentUuids");
      const names = validateList(input.names, "names");
      const url = new URL("/api/v1/template-center/" + templateId + "/reference", this.config.studioOrigin);
      if (componentUuids) url.searchParams.set("componentUuids", componentUuids.join(","));
      if (names) url.searchParams.set("names", names.join(","));
      const reference = await this.requestStudio(url.pathname + url.search);
      const gate = this.templateState();
      gate.listed = true;
      gate.publishedIds.add(templateId);
      if (reference?.device === "mobile" || reference?.device === "responsive") {
        gate.mobileTemplateIds.add(templateId);
      }
      if (componentUuids || names) {
        gate.inspectedIds.add(templateId);
        for (const item of [...(reference?.pages || []), ...(reference?.sections || [])]) {
          if (item && typeof item.uuid === "string" && item.uuid) {
            gate.inspectedPages.add(`${templateId}:${item.uuid}`);
          }
        }
        for (const uuid of componentUuids || []) {
          gate.inspectedPages.add(`${templateId}:${uuid}`);
        }
      }
      return reference;
    }
    if (method === "open_template") {
      const { templateId } = input;
      validateResourceId(templateId, "templateId");
      const catalog = await this.requestStudio("/api/v1/template-center");
      const allEntries = Array.isArray(catalog?.templates) ? catalog.templates : [];
      if (!allEntries.some((entry) => entry && entry.id === templateId && entry.published)) {
        throw new Error("No published template available: " + templateId);
      }
      await this.saveBeforeNavigation(await this.state());
      const url = new URL("/projects/" + templateId, this.config.studioOrigin);
      url.searchParams.set("publishedTemplate", "true");
      await win.loadURL(url.href);
      const { editorContext } = await this.ready();
      if (editorContext?.projectId !== templateId || !editorContext.publishedTemplateVersion || editorContext.canEdit !== false) {
        throw new Error("The requested read-only template publication did not open");
      }
      const gate = this.recordPublishedTemplates(allEntries);
      gate.publishedIds.add(templateId);
      gate.openedIds.add(templateId);
      return { opened: true, templateId, name: editorContext.projectName, version: editorContext.publishedTemplateVersion };
    }
    if (method === "open_design") {
      if (
        typeof input.projectId !== "string" ||
        !/^[A-Za-z0-9_-]+$/.test(input.projectId)
      ) {
        throw new Error("Invalid projectId");
      }
      const state = await this.state([]);
      if (state.projectId !== input.projectId || input.reopen === true || Boolean(state.editorContext?.publishedTemplateVersion)) {
        await this.saveBeforeNavigation(state);
        await win.loadURL(
          this.config.studioOrigin + "/projects/" + input.projectId,
        );
      }
      await this.ready();
      const identity = await this.editor("identify", {
        model: "unknown",
        client: "plasmic-desktop-mcp",
        skill: "plasmic",
      });
      if (identity.projectId !== input.projectId) {
        throw new Error("A different design was opened");
      }
      if (input.componentUuid) {
        await this.editor("navigate", { componentUuid: input.componentUuid });
      }
      return { opened: true, projectId: identity.projectId, projectName: identity.projectName, canEdit: identity.canEdit };
    }
    if (method === "execute_batch") {
      if (input.operations.some((op) => ["preview", "executeBatch"].includes(op.name))) throw new Error("Use top-level preview for runtime operations and execute_batch for one native mutation batch");
      this.assertTemplateGate(input.operations, context?.projectId);
      return this.editor("executeBatch", { operations: input.operations, reviewContext: input.reviewContext });
    }
    if (method === "execute") {
      if (["preview", "executeBatch"].includes(input.name)) throw new Error("Use top-level preview or execute_batch so operation context is checked");
      this.assertTemplateGate([{ name: input.name, input: input.input }], context?.projectId);
      try {
        const raw = await this.editor(input.name, input.input);
        if (input.name === "read") this.recordTemplateRead(raw, context?.projectId);
        return editorOutput(input.name, raw);
      }
      catch (error) {
        if (["insertHtml", "changeElement", "updateState"].includes(input.name)) error.message += ". Read the affected registered component contract (view:contract) and owning state/event context (view:context); correct this operation without changing the source expectations.";
        throw error;
      }
    }
    if (method === "get_editor_view") {
      const context = await this.editor("getEditorContext");
      return { projectId: context.projectId, branchId: context.branchId, sessionId: context.sessionId, view: context.editorView ?? null };
    }
    if (method === "search_stock_images") {
      return require("./stock-images.cjs").searchStockImages(input);
    }
    if (method === "generate_image") {
      return require("./image-service.cjs").requestImage(
        app.getPath("userData"),
        input,
        nativeImage,
      );
    }
    if (method === "vectorize_image") {
      const fs = require("node:fs/promises");
      const path = require("node:path");
      if (!path.isAbsolute(input.path)) {
        throw new Error("Image path must be absolute");
      }
      const stat = await fs.stat(input.path);
      if (!stat.isFile() || stat.size > 10 * 1024 * 1024) {
        throw new Error("Image must be at most 10 MiB");
      }
      const image = nativeImage.createFromBuffer(await fs.readFile(input.path));
      if (image.isEmpty()) {
        throw new Error("Cannot decode image");
      }
      const result = await this.computeGraphic("trace", input, { png: image.toPNG(), colors: input.colors });
      if (input.outputPath) {
        if (
          !path.isAbsolute(input.outputPath) ||
          path.extname(input.outputPath).toLowerCase() !== ".svg"
        ) {
          throw new Error("Use an absolute new .svg outputPath");
        }
        await fs.writeFile(input.outputPath, result.svg, { flag: "wx" });
        result.path = input.outputPath;
      }
      if (input.componentUuid) {
        result.design = await this.editor("insertHtml", {
          componentUuid: input.componentUuid,
          elementUuid: input.elementUuid,
          location: input.location || "append",
          html: result.svg,
        });
      }
      return result;
    }
    if (method === "make_vector") {
      const result = await this.computeGraphic("vector", input, input);
      if (input.componentUuid) {
        result.design = await this.editor("insertHtml", {
          componentUuid: input.componentUuid,
          elementUuid: input.elementUuid,
          location: input.location || "append",
          html: result.svg,
        });
      }
      return result;
    }
    if (method === "export_code") {
      const identity = await this.editor("identify", {
        model: "unknown",
        client: "plasmic-desktop-mcp",
        skill: "plasmic",
      });
      await this.editor("save");
      const options = {
        bypassCustomProtocolHandlers: true,
        credentials: "include",
      };
      const fetchBundle = async (projectId, componentIds) => {
        const response = await win.webContents.session.fetch(
          this.config.studioOrigin +
            "/api/v1/projects/" +
            encodeURIComponent(projectId) +
            "/code/components",
          {
            ...options,
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: this.config.studioOrigin,
            },
            body: JSON.stringify({
              platform: "react",
              version: "latest",
              componentIdOrNames: componentIds,
              imageOpts: { scheme: "files" },
              stylesOpts: { scheme: "css" },
            }),
          },
        );
        if (!response.ok) {
          throw new Error(
            "NAS React code generation failed: HTTP " + response.status,
          );
        }
        return response.json();
      };
      const {
        writeCodeBundle,
        getCssDependencyIds,
      } = require("./code-export.cjs");
      const resolved = await win.webContents.session.fetch(
        this.config.studioOrigin + "/api/v1/code/resolve-sync",
        {
          ...options,
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: this.config.studioOrigin,
          },
          body: JSON.stringify({
            projects: [
              {
                projectId: identity.projectId,
                versionRange: "latest",
                componentIdOrNames: input.componentUuids,
              },
            ],
            recursive: true,
          }),
        },
      );
      if (!resolved.ok) {
        throw new Error(
          "React dependency resolution failed: HTTP " + resolved.status,
        );
      }
      const resolution = await resolved.json();
      const project = resolution.projects.find(
        (item) => item.projectId === identity.projectId,
      );
      if (!project) {
        throw new Error("Codegen did not resolve the active project");
      }
      const bundle = await fetchBundle(
        identity.projectId,
        project.componentIds,
      );
      const dependencies = [];
      const seen = new Set([identity.projectId]);
      const pending = [bundle];
      for (const current of pending) {
        for (const projectId of getCssDependencyIds(current)) {
          if (!seen.has(projectId)) {
            seen.add(projectId);
            const dependency = await fetchBundle(projectId, []);
            dependencies.push(dependency);
            pending.push(dependency);
          }
        }
      }
      for (const current of [bundle, ...dependencies]) {
        for (const asset of current.imageAssets || []) {
          if (/^https?:\/\//.test(asset.blob)) {
            const url = new URL(asset.blob);
            const response = await win.webContents.session.fetch(url.href, {
              bypassCustomProtocolHandlers: true,
              credentials:
                url.origin === this.config.studioOrigin ? "include" : "omit",
            });
            if (!response.ok) {
              throw new Error(
                `Image download failed: ${asset.fileName} (HTTP ${response.status})`,
              );
            }
            asset.blob = Buffer.from(await response.arrayBuffer()).toString(
              "base64",
            );
          }
        }
      }
      return writeCodeBundle(input.outputPath, bundle, dependencies);
    }
    if (method === "reference_browser" || method === "import_reference") {
      if (!this.browser) throw new Error("The desktop reference browser is not ready");
      if (method === "reference_browser" && input.action === "close") return this.browser.command(input);
      if (method === "reference_browser" && !["load_page", "get_state", "select_element", "set_import_height", "capture", "cdp"].includes(input.action)) throw new Error("Use reference_browser load_page with an explicit external URL; a source-free open is not supported");
      const source = method === "reference_browser" && input.action === "load_page" ? input.url : this.browser.state.url;
      this.referenceUrl(source);
      if (method === "import_reference") {
        if (!["editable", "screenshot"].includes(input.action)) throw new Error("Invalid reference import mode");
        if (input.action === "editable" && input.target === "visible_area") throw new Error("Editable import supports full_page or selection");
        return this.browser.command({ ...input, action: input.action === "editable" ? "import_to_canvas" : "screenshot_to_canvas" });
      }
      if (input.action === "cdp") {
        const methods = new Set(["DOM.getDocument", "DOM.getFlattenedDocument", "DOM.describeNode", "DOM.getOuterHTML", "DOM.getAttributes", "DOM.getBoxModel", "DOM.getContentQuads", "DOM.querySelector", "DOM.querySelectorAll", "CSS.getComputedStyleForNode", "CSS.getMatchedStylesForNode", "Accessibility.getFullAXTree", "Accessibility.getPartialAXTree", "Page.captureScreenshot"]);
        if (input.method === "Runtime.evaluate") input = { ...input, params: { ...input.params, throwOnSideEffect: true, awaitPromise: false } };
        else if (!methods.has(input.method)) throw new Error("reference_browser CDP is read-only; use native preview for interactions");
      }
      return this.browser.command(input);
    }
    if (method === "browser") {
      if (!this.browser)
        throw new Error("The desktop reference browser is not ready");
      if (input.action === "load_page") this.referenceUrl(input.url);
      return this.browser.command(input);
    }
    if (method === "capture_browser") {
      this.referenceUrl(input.url);
      return require("./browser-capture.cjs").captureBrowser(input);
    }
    if (method === "import_image") {
      const fs = require("node:fs/promises");
      const path = require("node:path");
      if (!path.isAbsolute(input.path)) {
        throw new Error("Image path must be absolute");
      }
      const stat = await fs.stat(input.path);
      if (!stat.isFile() || stat.size > 10 * 1024 * 1024) {
        throw new Error("Provide a raster image file up to 10 MiB");
      }
      const bytes = await fs.readFile(input.path);
      return this.uploadImage(bytes, path.parse(input.path).name);
    }
    if (method === "read_image") {
      const frames = await canvasFrames(win, undefined, undefined, { imagesOnly: true });
      const images = frames.flatMap(({ layout }) => layout.images);
      if (!images.some((image) => image.src === input.src)) {
        throw new Error(
          "Image source is not present in the current design; call snapshot_layout first",
        );
      }
      let data;
      if (input.src.startsWith("data:")) {
        const match = input.src.match(
          /^data:image\/(?:png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/,
        );
        if (!match) {
          throw new Error("Unsupported image data URL");
        }
        data = Buffer.from(match[1], "base64");
      } else {
        const response = await win.webContents.session.fetch(input.src);
        if (!response.ok) {
          throw new Error("Image request failed: HTTP " + response.status);
        }
        data = Buffer.from(await response.arrayBuffer());
      }
      if (data.length > 10 * 1024 * 1024) {
        throw new Error("Image exceeds 10 MiB");
      }
      const image = nativeImage.createFromBuffer(data);
      if (image.isEmpty()) {
        throw new Error("Image format cannot be decoded");
      }
      return encodeImagePreview(image.toPNG());
    }
    if (method === "export_pages") {
      const path = require("node:path");
      const fs = require("node:fs/promises");
      if (
        !path.isAbsolute(input.outputPath) ||
        path.extname(input.outputPath).toLowerCase() !== ".pdf"
      ) {
        throw new Error("outputPath must be an absolute .pdf file");
      }
      const { PDFDocument } = require("pdf-lib");
      const signal = this.signalContext.getStore();
      const merged = await PDFDocument.create();
      for (const page of input.pages) {
        const rendered = await this.inspectCanvas(
          page,
          (inspectionId) =>
            renderCanvas(win, {
              ...page,
              inspectionId,
              format: "pdf",
            }, signal),
          true,
        );
        const document = await PDFDocument.load(rendered.pdf);
        for (const copied of await merged.copyPages(
          document,
          document.getPageIndices(),
        )) {
          merged.addPage(copied);
        }
      }
      const data = await merged.save();
      signal?.throwIfAborted();
      await fs.writeFile(input.outputPath, data, { flag: "wx" });
      return {
        path: input.outputPath,
        pages: merged.getPageCount(),
        bytes: data.length,
        format: "pdf",
      };
    }
    if (
      ["snapshot_layout", "export_design", "get_screenshot"].includes(method)
    ) {
      if (input.fullContent && input.mode === "workspace") {
        throw new Error("fullContent requires artboard mode; workspace captures only the visible editor");
      }
      const signal = this.signalContext.getStore();
      return this.inspectCanvas(
        input,
        async (inspectionId) => {
          if (method === "snapshot_layout") {
            const frames = (await canvasFrames(
              win, inspectionId, undefined, undefined, signal, input.liveCanvas ? input.frameUuid : undefined,
            ))
              .filter(({ layout }) => !input.frameUuid || layout.frameUuid === input.frameUuid);
            if (input.frameUuid && !frames.length) throw new Error("Requested frame has no rendered layout");
            return {
              check: "layout",
              checked: ["horizontal-overflow", "table-cell-control-overflow", "image-load"],
              notChecked: [
                "interactions",
                "responsive-breakpoints",
                "content-overlap",
              ],
              frames: frames.map(({ layout }) => require("./layout-read.cjs").readLayout(layout, input)),
            };
          }
          if (method === "export_design") {
            return exportCanvas(win, { ...input, inspectionId }, signal);
          }
          if (input.mode !== "workspace") {
            if (input.rect) {
              throw new Error("rect requires mode workspace");
            }
            const result = await renderCanvas(win, {
              ...input,
              inspectionId,
            }, signal);
            return {
              ...(await encodeImagePreview(result.image.toPNG(), { lossless: input.fullResolution ?? input.fullContent ?? false })),
              rendering: "static",
              sourceViewport: result.sourceViewport,
              resized: result.resized,
              ...(result.fullContent ? { fullContent: result.fullContent } : {}),
            };
          }
          if (input.elementUuid) {
            throw new Error("elementUuid requires artboard mode");
          }
          await this.invoke("renderReady");
          if (input.rect) {
            const bounds = win.window.getContentBounds();
            if (
              !["x", "y", "width", "height"].every((key) =>
                Number.isInteger(input.rect[key]),
              ) ||
              input.rect.x < 0 ||
              input.rect.y < 0 ||
              input.rect.width <= 0 ||
              input.rect.height <= 0 ||
              input.rect.x + input.rect.width > bounds.width ||
              input.rect.y + input.rect.height > bounds.height
            ) {
              throw new Error(
                "Screenshot rectangle must fit within the viewport",
              );
            }
          }
          const image = await win.webContents.capturePage(input.rect);
          return encodeImagePreview(image.toPNG(), { lossless: input.fullResolution === true });
        },
        method === "export_design",
      );
    }
    throw new Error("Unknown desktop command");
  }
  async browserImportContext() {
    await this.ready();
    const context = await this.editor("getEditorContext");
    if (!context.canEdit)
      throw new Error("Open an editable current project before importing");
    return {
      projectId: context.projectId,
      destinationName: context.browserImportCanvasName,
      ...(context.editorView
        ? {
            sourceArena: {
              id: context.editorView.arenaId,
              type: context.editorView.arenaType,
            },
          }
        : {}),
    };
  }
  async importBrowserHtml(input) {
    const result = await this.editor("importWebPage", input);
    const context = await this.editor("getEditorContext");
    return {
      ...result,
      projectId: input.projectId,
      changeCounter: context.changeCounter,
    };
  }
  async locateBrowserImport(result) {
    if (!result) throw new Error("Import a page first");
    const context = await this.editor("getEditorContext");
    if (context.projectId !== result.projectId)
      throw new Error("Reopen the imported project first");
    await this.editor("navigateCanvas", {
      canvasName: result.canvasName,
      frameUuid: result.frameUuid,
    });
    if (result.elementUuids[0])
      await this.editor("selectElement", {
        componentUuid: result.componentUuid,
        elementUuid: result.elementUuids[0],
        frameUuid: result.frameUuid,
      });
    this.getStudio().window.show();
    return { located: true };
  }
  async undoBrowserImport(result) {
    if (!result) throw new Error("Import a page first");
    const context = await this.editor("getEditorContext");
    if (
      context.projectId !== result.projectId ||
      context.changeCounter !== result.changeCounter
    )
      throw new Error(
        "The design changed after import; use Studio undo history instead",
      );
    return this.editor("undo");
  }
  async uploadImage(bytes, name = "WebScreenshot") {
    if (bytes.length > 10 * 1024 * 1024)
      throw new Error("Image exceeds 10 MiB");
    const win = this.getStudio();
    const image = nativeImage.createFromBuffer(bytes);
    if (image.isEmpty()) {
      throw new Error("Image format cannot be decoded");
    }
    const options = {
      bypassCustomProtocolHandlers: true,
      credentials: "include",
    };
    const body = new FormData();
    body.append(
      "file",
      new Blob([image.toPNG()], { type: "image/png" }),
      name + ".png",
    );
    const response = await win.webContents.session.fetch(
      this.config.studioOrigin + "/api/v1/image/upload",
      {
        ...options,
        method: "POST",
        body,
        headers: { Origin: this.config.studioOrigin },
      },
    );
    if (!response.ok) {
      throw new Error("Image upload failed: HTTP " + response.status);
    }
    const result = await response.json();
    if (!result.dataUri) {
      throw new Error("NAS did not return an image source");
    }
    return {
      src: result.dataUri,
      width: result.width || image.getSize().width,
      height: result.height || image.getSize().height,
      mimeType: result.mimeType,
    };
  }
  async computeGraphic(task, input, payload) {
    const before = input.componentUuid ? await this.editor("getEditorContext") : null;
    const result = await this.graphics.run(task, payload, { signal: this.signalContext.getStore() });
    if (before) {
      const after = await this.editor("getEditorContext");
      if (["projectId", "branchId", "sessionId", "mode", "canEdit"].some(key => before[key] !== after[key])) {
        throw contextError({ surface: "editor", projectId: before.projectId, sessionId: before.sessionId },
          currentContext(await this.state(), this.config.studioOrigin), "Editor changed during background graphics computation");
      }
    }
    return result;
  }
  async inspectCanvas(input, read, forExport = false) {
    if (input.liveCanvas) {
      if (!input.frameUuid || input.componentUuid || input.mode === "workspace" || forExport) {
        throw new Error("liveCanvas requires frameUuid alone as the target and an artboard screenshot or layout read");
      }
      return read(undefined);
    }
    if (input.mode === "workspace" && (input.componentUuid || input.frameUuid)) {
      throw new Error(
        "Workspace captures use the current canvas; use artboard mode to inspect componentUuid/frameUuid without navigation",
      );
    }
    if (!input.componentUuid && !input.frameUuid && !forExport) {
      return read(undefined);
    }
    const inspectionInput = {};
    if (input.componentUuid) {
      inspectionInput.componentUuid = input.componentUuid;
    }
    if (input.frameUuid) {
      inspectionInput.frameUuid = input.frameUuid;
    }
    if (forExport) {
      inspectionInput.forExport = true;
      if (!input.frameUuid && !input.componentUuid) {
        const frames = await canvasFrames(this.getStudio(), undefined, undefined, {
          summaryOnly: !input.artboardElementUuid,
        });
        const matching = input.artboardElementUuid
          ? frames.filter(({ layout }) =>
              layout.elements.some(
                (element) => element.elementUuid === input.artboardElementUuid,
              ),
            )
          : frames;
        inspectionInput.frameUuid =
          matching.length === 1
            ? matching[0].layout.frameUuid
            : (await this.editor("getEditorContext", {})).frameUuid;
        if (!inspectionInput.frameUuid) {
          throw new Error("Select an artboard or specify frameUuid");
        }
      }
    }
    const inspection = await this.editor(
      "beginCanvasInspection",
      inspectionInput,
    );
    try {
      return await read(inspection.inspectionId);
    } finally {
      await this.signalContext.run(undefined, () => this.editor("endCanvasInspection", {
        inspectionId: inspection.inspectionId,
      }));
    }
  }
  cancelPending(contents, message) {
    for (const [id, request] of this.pending) {
      if (contents && request.contents !== contents) {
        continue;
      }
      clearTimeout(request.timer);
      request.finishTrace("cancelled");
      request.cancel();
      request.cleanup();
      request.reject(new Error(message));
      this.pending.delete(id);
    }
  }
  close() {
    void this.graphics.close();
    this.browser?.dispose();
    void this.references.close().catch(() => {});
    ipcMain.removeListener("desktop:result", this.receive);
    this.cancelPending(undefined, "Desktop closed");
  }
}
module.exports = { DesktopController };
