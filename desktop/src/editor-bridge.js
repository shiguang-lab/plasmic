// Runs in Studio's main world. Only existing, validated editor operations are
// callable; this does not evaluate code supplied by MCP clients.
(() => {
  if (window.top !== window) {
    return;
  }
  const pending = new Map();
  window.addEventListener("message", async (event) => {
    if (
      event.source !== window ||
      event.origin !== location.origin ||
      !["plasmic-desktop-request", "plasmic-desktop-cancel", "plasmic-desktop-caller-disconnected"].includes(event.data?.channel)
    ) {
      return;
    }
    const { id, method, input, caller } = event.data;
    if (event.data.channel === "plasmic-desktop-caller-disconnected") {
      await window.PLASMIC_AI_TOOLS?._clearCallerActivity(event.data.callerId);
      return;
    }
    if (event.data.channel === "plasmic-desktop-cancel") {
      pending.get(id)?.abort();
      return;
    }
    const trace = (stage) => console.info("[Desktop metadata] " + id + " " + stage);
    const controller = new AbortController();
    pending.set(id, controller);
    let result;
    try {
      const tools = window.PLASMIC_AI_TOOLS;
      if (method === "flushDraft" || method === "showDrafts") {
        result = { protected: window.desktopDraftAction ? await window.desktopDraftAction(method === "flushDraft" ? "flush" : "show") : true };
      } else if (method === "editorViewAction") {
        if (!window.desktopEditorViewAction) {
          throw new Error("Open a design before running view actions");
        }
        result = { success: true, state: await window.desktopEditorViewAction(input?.action) };
      } else if (method === "editorFileAction") {
        if (!window.desktopEditorFileAction) {
          throw new Error("Open a design before running file actions");
        }
        result = { success: true, ...(await window.desktopEditorFileAction(input)) };
      } else if (method === "metadata") {
        trace("page-received");
        let editorContext = null;
        if (tools) {
          trace("context-requested");
          const context = await tools.getEditorContext({});
          trace("context-returned");
          if (!context.success) {
            throw new Error(context.error.message);
          }
          editorContext = JSON.parse(context.output);
        }
        const metadata = tools?._meta || {};
        const toolNames = input?.toolNames;
        const availableEditorTools = Object.keys(metadata);
        result = {
          ready: !!tools,
          tools: toolNames === undefined ? metadata : Object.fromEntries(toolNames.map((name) => {
            if (!Object.hasOwn(metadata, name)) {
              throw new Error(`Editor schema unavailable: ${name}`);
            }
            return [name, metadata[name]];
          })),
          ...(toolNames === undefined ? {} : { availableEditorTools }),
          editorContext,
        };
      } else if (method === "readImageAssetSources") {
        if (!tools || typeof tools._readImageAssetSources !== "function") {
          throw new Error("Open a design before reading image assets");
        }
        result = {
          success: true,
          assets: await tools._readImageAssetSources(input || {}),
        };
      } else if (method === "renderReady") {
        await document.fonts.ready;
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
        result = { ready: true };
      } else {
        if (!tools || !Object.hasOwn(tools._meta, method)) {
          throw new Error("Open a design before calling editor tools");
        }
        result = await tools[method](input, caller, controller.signal);
      }
    } catch (error) {
      result = { success: false, error: { message: error.message } };
    } finally {
      pending.delete(id);
    }
    if (method === "metadata") trace("page-replied");
    window.postMessage(
      { channel: "plasmic-desktop-response", id, result },
      location.origin,
    );
  });
})();
