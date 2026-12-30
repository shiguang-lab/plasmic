(() => {
  if (window.top !== window || !window.desktopMcpGuide) {
    return;
  }

  const { t, snapshot, subscribe } = window.desktopUiI18n;
  let latestStatus = { visible: false, detectedCount: 0, detectedLabels: [] };
  let busy = false;
  let observedUpdateToast;

  const style = document.createElement("style");
  style.textContent = `
    #plasmic-desktop-mcp-guide {
      position: fixed;
      right: 20px;
      bottom: 20px;
      z-index: 2147483639;
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      gap: 12px;
      width: min(372px, calc(100vw - 32px));
      padding: 14px;
      border: 1px solid var(--ui-border, color-mix(in srgb, currentColor 14%, transparent));
      border-radius: 12px;
      background: var(--ui-elevated, var(--ui-surface, #1f1f23));
      color: var(--ui-text, #f4f4f5);
      box-shadow: 0 8px 28px rgba(0, 0, 0, 0.16), 0 2px 6px rgba(0, 0, 0, 0.08);
      font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      -webkit-app-region: no-drag;
    }
    #plasmic-desktop-mcp-guide[hidden] { display: none; }
    #plasmic-desktop-mcp-guide .guide-body {
      display: flex;
      align-items: flex-start;
      gap: 10px;
    }
    #plasmic-desktop-mcp-guide .guide-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      width: 18px;
      height: 20px;
      color: var(--ui-primary, #9474ff);
    }
    #plasmic-desktop-mcp-guide svg { width: 16px; height: 16px; }
    #plasmic-desktop-mcp-guide .guide-copy {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    #plasmic-desktop-mcp-guide .guide-title {
      margin: 0;
      font-size: 13px;
      font-weight: 600;
      line-height: 1.35;
      color: var(--ui-text, #f4f4f5);
    }
    #plasmic-desktop-mcp-guide .guide-text {
      margin: 0;
      font-size: 12px;
      line-height: 1.45;
      color: var(--ui-muted, color-mix(in srgb, currentColor 72%, transparent));
      white-space: normal;
      overflow-wrap: break-word;
      text-wrap: pretty;
    }
    #plasmic-desktop-mcp-guide .guide-dismiss {
      flex-shrink: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 22px;
      margin: -2px -4px 0 0;
      padding: 0;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: inherit;
      opacity: 0.55;
      cursor: pointer;
      transition: opacity 120ms, background-color 120ms;
    }
    #plasmic-desktop-mcp-guide .guide-dismiss svg { width: 14px; height: 14px; }
    #plasmic-desktop-mcp-guide .guide-dismiss:hover {
      opacity: 1;
      background: color-mix(in srgb, currentColor 10%, transparent);
    }
    #plasmic-desktop-mcp-guide .guide-actions {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      flex-wrap: wrap;
      gap: 8px;
    }
    #plasmic-desktop-mcp-guide .guide-secondary {
      min-height: 28px;
      padding: 0 10px;
      border: 1px solid var(--ui-border, color-mix(in srgb, currentColor 16%, transparent));
      border-radius: 7px;
      background: transparent;
      color: inherit;
      cursor: pointer;
      font: 500 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      white-space: nowrap;
      transition: background-color 120ms;
    }
    #plasmic-desktop-mcp-guide .guide-secondary:hover:not(:disabled) {
      background: color-mix(in srgb, currentColor 7%, transparent);
    }
    #plasmic-desktop-mcp-guide .guide-action {
      min-height: 28px;
      padding: 0 12px;
      border: 0;
      border-radius: 7px;
      background: var(--ui-primary, #7955d9);
      color: #fff;
      cursor: pointer;
      font: 500 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      white-space: nowrap;
      transition: filter 120ms;
    }
    #plasmic-desktop-mcp-guide .guide-action:hover:not(:disabled) {
      filter: brightness(1.08);
    }
    #plasmic-desktop-mcp-guide :is(.guide-dismiss,.guide-secondary,.guide-action):disabled {
      opacity: 0.6;
      cursor: default;
    }
    #plasmic-desktop-mcp-guide :is(.guide-dismiss,.guide-secondary,.guide-action):focus-visible {
      outline: 2px solid var(--ui-primary, #9474ff);
      outline-offset: 2px;
    }
    @media (prefers-reduced-motion: reduce) {
      #plasmic-desktop-mcp-guide * {
        transition: none !important;
        animation: none !important;
      }
    }
  `;

  const toast = document.createElement("div");
  toast.id = "plasmic-desktop-mcp-guide";
  toast.setAttribute("role", "status");
  toast.setAttribute("aria-live", "polite");
  toast.hidden = true;

  const body = document.createElement("div");
  body.className = "guide-body";

  const icon = document.createElement("span");
  icon.className = "guide-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 2.5v3m5-3v3M3.5 5.5h9v2a4.5 4.5 0 0 1-9 0v-2ZM8 12v2"/></svg>`;

  const copy = document.createElement("div");
  copy.className = "guide-copy";

  const title = document.createElement("p");
  title.className = "guide-title";

  const text = document.createElement("p");
  text.className = "guide-text";

  copy.append(title, text);

  const dismissButton = document.createElement("button");
  dismissButton.className = "guide-dismiss";
  dismissButton.type = "button";
  dismissButton.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>`;

  body.append(icon, copy, dismissButton);

  const actions = document.createElement("div");
  actions.className = "guide-actions";

  const secondary = document.createElement("button");
  secondary.className = "guide-secondary";
  secondary.type = "button";

  const action = document.createElement("button");
  action.className = "guide-action";
  action.type = "button";

  actions.append(secondary, action);
  toast.append(body, actions);

  function formatClients(status) {
    const labels = Array.isArray(status?.detectedLabels)
      ? status.detectedLabels.filter(Boolean)
      : [];
    const total = Number(status?.detectedCount) || labels.length;
    const locale = snapshot()?.locale || "en";
    const separator = locale === "zh-CN" || locale === "zh-TW" || locale === "ja" ? "、" : ", ";
    const joined = labels.join(separator);
    const remaining = total - labels.length;
    if (remaining > 0) {
      return t("{clients} and {remaining} more", {
        clients: joined,
        remaining,
      });
    }
    return joined;
  }

  function isUpdateToastVisible() {
    const updateToast = document.getElementById("plasmic-desktop-update-toast");
    return !!(updateToast && !updateToast.hidden);
  }

  function observeUpdateToast() {
    const updateToast = document.getElementById("plasmic-desktop-update-toast");
    if (!updateToast || updateToast === observedUpdateToast) {
      return;
    }
    observedUpdateToast = updateToast;
    updateObserver.disconnect();
    updateObserver.observe(updateToast, {
      attributes: true,
      attributeFilter: ["hidden"],
    });
    if (toast.parentElement) {
      bodyObserver.disconnect();
    }
  }

  function mount() {
    if (document.head && style.parentElement !== document.head) {
      document.head.append(style);
    }
    if (document.body && !toast.parentElement) {
      document.body.append(toast);
      bodyObserver.disconnect();
      bodyObserver.observe(document.body, { childList: true });
    }
    observeUpdateToast();
  }

  function render(status = latestStatus) {
    latestStatus = status || { visible: false, detectedCount: 0, detectedLabels: [] };
    mount();
    if (!latestStatus.visible || isUpdateToastVisible()) {
      toast.hidden = true;
      return;
    }
    title.textContent = t("Connect AI tools via MCP");
    const clients = formatClients(latestStatus);
    text.textContent = clients
      ? t(
          "Detected {clients}. Connect with one click so AI can read and edit your open designs.",
          { clients },
        )
      : t("Connect AI coding tools to read and edit your open designs directly.");
    dismissButton.setAttribute("aria-label", t("Close"));
    secondary.textContent = t("Not now");
    action.textContent = t("Configure MCP");
    dismissButton.disabled = busy;
    secondary.disabled = busy;
    action.disabled = busy;
    toast.hidden = false;
  }

  async function runCommand(command) {
    if (command !== "status" && busy) {
      return;
    }
    if (command !== "status") {
      busy = true;
      render(latestStatus);
    }
    try {
      render(await window.desktopMcpGuide.command(command));
    } catch {
      if (command === "status") {
        render({ visible: false, detectedCount: 0, detectedLabels: [] });
      }
    } finally {
      if (command !== "status") {
        busy = false;
        render(latestStatus);
      }
    }
  }

  dismissButton.onclick = () => void runCommand("dismiss");
  secondary.onclick = () => void runCommand("dismiss");
  action.onclick = () => void runCommand("open");

  const updateObserver = new MutationObserver(() => render(latestStatus));
  const bodyObserver = new MutationObserver(() => {
    const wasMissing = !toast.parentElement;
    observeUpdateToast();
    if (wasMissing && document.body) {
      render(latestStatus);
    } else if (observedUpdateToast) {
      render(latestStatus);
    }
  });
  if (document.body) {
    bodyObserver.observe(document.body, { childList: true });
  } else if (document.documentElement) {
    bodyObserver.observe(document.documentElement, { childList: true });
  }

  window.desktopMcpGuide.onStatus(render);
  subscribe(() => render(latestStatus));
  void runCommand("status");
})();
