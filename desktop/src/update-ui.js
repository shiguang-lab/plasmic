(() => {
  const { studioOrigin, canvasOrigin } = document.currentScript?.dataset || {};
  const isMain = window.top === window;
  if (
    isMain
      ? !window.desktopUpdates
      : window.parent !== window.top || location.origin !== canvasOrigin
  ) {
    return;
  }

  const { t, setSnapshot, snapshot, subscribe } = window.desktopUiI18n;
  let latestStatus;
  const editorFrame = () => document.querySelector("iframe.studio-frame");
  const sendStatus = (status) => {
    latestStatus = status;
    editorFrame()?.contentWindow?.postMessage(
      { channel: "plasmic-desktop-update-status", status },
      canvasOrigin,
    );
    render(status);
  };
  const sendLocale = () =>
    editorFrame()?.contentWindow?.postMessage(
      { channel: "plasmic-desktop-ui-locale", localization: snapshot() },
      canvasOrigin,
    );
  if (isMain) {
    // Only the bundled editor's direct frame may invoke the main-frame bridge.
    window.addEventListener("message", async (event) => {
      if (
        event.origin !== canvasOrigin ||
        event.source !== editorFrame()?.contentWindow ||
        event.data?.channel !== "plasmic-desktop-update-command"
      ) {
        return;
      }
      const command = event.data.command;
      if (!["status", "open"].includes(command)) {
        return;
      }
      if (command === "status") {
        sendLocale();
      }
      if (command === "status" && latestStatus) {
        sendStatus(latestStatus);
        return;
      }
      await runCommand(command);
    });
  } else {
    window.addEventListener("message", (event) => {
      if (event.origin !== studioOrigin || event.source !== window.parent) {
        return;
      }
      if (event.data?.channel === "plasmic-desktop-update-status") {
        render(event.data.status);
      }
      if (event.data?.channel === "plasmic-desktop-ui-locale") {
        setSnapshot(event.data.localization);
      }
    });
  }

  const style = document.createElement("style");
  style.textContent = `
    #plasmic-desktop-update { display: inline-flex; position: relative; flex-shrink: 0; align-items: center; justify-content: center; width: auto; height: 32px; margin: 0; color: var(--ui-text, inherit); -webkit-app-region: no-drag; font: 12px/1.5 -apple-system, BlinkMacSystemFont, sans-serif; }
    #plasmic-desktop-update[hidden] { display: none; }
    #plasmic-desktop-update .update-action { box-sizing: border-box; display: flex; position: relative; align-items: center; justify-content: center; flex-shrink: 0; width: 32px; height: 32px; padding: 0 8px; overflow: hidden; border: 0; border-radius: 8px; background: transparent; color: inherit; cursor: pointer; font: inherit; transition: background-color 220ms; }
    #plasmic-desktop-update .update-action:focus-visible { outline: 2px solid #0285ff; outline-offset: 2px; }
    #plasmic-desktop-update .update-action:disabled { cursor: default; }
    #plasmic-desktop-update .update-icon { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; opacity: .65; transition: opacity 80ms; }
    #plasmic-desktop-update .update-spinner { animation: plasmic-update-spin 1s linear infinite; }
    #plasmic-desktop-update .update-tooltip { position: fixed; inset: auto; margin: 0; box-sizing: border-box; width: max-content; max-width: min(280px, calc(100vw - 16px)); padding: 6px 10px; border: 0; border-radius: 8px; overflow: visible; background: #27272a; color: white; pointer-events: none; font: 12px/1.5 -apple-system, BlinkMacSystemFont, sans-serif; }
    [data-desktop-update-slot=header] { display: inline-flex; align-items: center; -webkit-app-region: no-drag; }
    [data-desktop-update-slot=header]:empty, [data-desktop-update-slot=header]:has(> [hidden]) { display: none; }
    #plasmic-desktop-update .update-action:hover { background: color-mix(in srgb, currentColor 8%, transparent); }
    #plasmic-desktop-update .update-action:is(:hover,:focus-visible) .update-icon { opacity: 1; transform: none; }
    #plasmic-desktop-update svg { width: 16px; height: 16px; }
    #plasmic-desktop-update:is([data-phase=downloading],[data-phase=downloaded]) .update-icon { opacity: 1; }
    #plasmic-desktop-update:is([data-phase=downloading],[data-phase=downloaded]) .update-action { color: #0285ff; background: color-mix(in srgb, #0285ff 10%, transparent); }
    #plasmic-desktop-update .update-tooltip::before { content: ""; position: absolute; top: -4px; left: var(--update-tooltip-arrow-x); width: 8px; height: 8px; background: inherit; transform: translateX(-50%) rotate(45deg); }
    #plasmic-desktop-update[data-tooltip-side=above] .update-tooltip::before { top: auto; bottom: -4px; }
    @keyframes plasmic-update-spin { to { transform: rotate(360deg); } }
    #plasmic-desktop-update-toast { position: fixed; right: 20px; bottom: 20px; z-index: 2147483640; box-sizing: border-box; display: flex; flex-direction: column; gap: 12px; width: min(372px, calc(100vw - 32px)); padding: 14px; border: 1px solid var(--ui-border, color-mix(in srgb, currentColor 14%, transparent)); border-radius: 12px; background: var(--ui-elevated, var(--ui-surface, #1f1f23)); color: var(--ui-text, #f4f4f5); box-shadow: 0 8px 28px rgba(0, 0, 0, 0.16), 0 2px 6px rgba(0, 0, 0, 0.08); font: 13px/1.45 -apple-system, BlinkMacSystemFont, sans-serif; -webkit-app-region: no-drag; }
    #plasmic-desktop-update-toast[hidden] { display: none; }
    #plasmic-desktop-update-toast .toast-body { display: flex; align-items: flex-start; gap: 10px; }
    #plasmic-desktop-update-toast .toast-icon { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; width: 16px; height: 19px; color: #0285ff; }
    #plasmic-desktop-update-toast svg { width: 16px; height: 16px; }
    #plasmic-desktop-update-toast .toast-text { flex: 1 1 auto; min-width: 0; white-space: normal; overflow-wrap: break-word; text-wrap: pretty; cursor: pointer; }
    #plasmic-desktop-update-toast .toast-dismiss { flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; margin: -2px -4px 0 0; padding: 0; border: 0; border-radius: 6px; background: transparent; color: inherit; opacity: 0.55; cursor: pointer; transition: opacity 120ms, background-color 120ms; }
    #plasmic-desktop-update-toast .toast-dismiss svg { width: 14px; height: 14px; }
    #plasmic-desktop-update-toast .toast-dismiss[hidden] { display: none; }
    #plasmic-desktop-update-toast .toast-dismiss:hover { opacity: 1; background: color-mix(in srgb, currentColor 10%, transparent); }
    #plasmic-desktop-update-toast .toast-progress { height: 3px; border-radius: 999px; background: color-mix(in srgb, currentColor 12%, transparent); overflow: hidden; }
    #plasmic-desktop-update-toast .toast-progress[hidden] { display: none; }
    #plasmic-desktop-update-toast .toast-progress-bar { height: 100%; width: 0; border-radius: inherit; background: #0285ff; transition: width 180ms ease; }
    #plasmic-desktop-update-toast .toast-actions { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 8px; }
    #plasmic-desktop-update-toast .toast-actions[hidden] { display: none; }
    #plasmic-desktop-update-toast .toast-secondary { display: inline-flex; align-items: center; justify-content: center; gap: 6px; flex-shrink: 0; height: 28px; padding: 0 11px; border: 1px solid color-mix(in srgb, currentColor 18%, transparent); border-radius: 7px; background: transparent; color: inherit; cursor: pointer; font: 500 12px/1 -apple-system, BlinkMacSystemFont, sans-serif; white-space: nowrap; transition: background-color 120ms, border-color 120ms, color 120ms; }
    #plasmic-desktop-update-toast .toast-secondary[hidden] { display: none; }
    #plasmic-desktop-update-toast .toast-secondary:hover { background: color-mix(in srgb, currentColor 8%, transparent); }
    #plasmic-desktop-update-toast .toast-secondary[aria-pressed="true"] { border-color: color-mix(in srgb, #0285ff 70%, transparent); color: color-mix(in srgb, #0285ff 82%, currentColor); background: color-mix(in srgb, #0285ff 12%, transparent); }
    #plasmic-desktop-update-toast .toast-secondary[aria-pressed="true"]::before { content: ""; width: 4px; height: 8px; margin-top: -2px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: rotate(45deg); }
    #plasmic-desktop-update-toast .toast-action { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; height: 28px; padding: 0 12px; border: 0; border-radius: 7px; background: #0285ff; color: #ffffff; cursor: pointer; font: 500 12px/1 -apple-system, BlinkMacSystemFont, sans-serif; white-space: nowrap; transition: background-color 120ms; }
    #plasmic-desktop-update-toast .toast-action[hidden] { display: none; }
    #plasmic-desktop-update-toast .toast-action:hover:not(:disabled) { background: #1a91ff; }
    #plasmic-desktop-update-toast .toast-action:disabled { opacity: 0.6; cursor: default; }
    #plasmic-desktop-update-toast :is(.toast-dismiss,.toast-secondary,.toast-action):focus-visible { outline: 2px solid #0285ff; outline-offset: 2px; }
    @media (prefers-reduced-motion: reduce) { #plasmic-desktop-update *, #plasmic-desktop-update-toast * { transition: none !important; animation: none !important; } }
  `;
  document.head.append(style);
  const control = document.createElement("span");
  control.id = "plasmic-desktop-update";
  control.hidden = true;
  const button = document.createElement("button");
  button.className = "update-action";
  button.type = "button";
  button.setAttribute("aria-haspopup", "dialog");
  const icon = document.createElement("span");
  icon.className = "update-icon";
  icon.setAttribute("aria-hidden", "true");
  const tooltip = document.createElement("span");
  tooltip.className = "update-tooltip";
  tooltip.setAttribute("role", "tooltip");
  tooltip.setAttribute("popover", "manual");
  const showTooltip = () => {
    const rect = button.getBoundingClientRect();
    tooltip.style.left = `${rect.left}px`;
    tooltip.style.top = `${rect.bottom + 8}px`;
    tooltip.showPopover();
    const width = tooltip.getBoundingClientRect().width;
    const left = Math.max(
      8,
      Math.min(
        rect.left + (rect.width - width) / 2,
        window.innerWidth - width - 8,
      ),
    );
    tooltip.style.left = `${left}px`;
    if (control.dataset.tooltipSide === "above") {
      tooltip.style.top = `${rect.top - tooltip.getBoundingClientRect().height - 8}px`;
    }
    tooltip.style.setProperty(
      "--update-tooltip-arrow-x",
      `${rect.left + rect.width / 2 - left}px`,
    );
  };
  const hideTooltip = () => {
    tooltip.hidePopover();
  };
  control.addEventListener("mouseenter", showTooltip);
  control.addEventListener("mouseleave", hideTooltip);
  control.addEventListener("focusin", showTooltip);
  control.addEventListener("focusout", hideTooltip);
  window.addEventListener("resize", () => {
    if (tooltip.matches(":popover-open")) {
      showTooltip();
    }
  });
  button.append(icon);
  control.append(button, tooltip);
  let dismissedStage = "";
  let autoRestartVersion = "";
  const toast = document.createElement("div");
  toast.id = "plasmic-desktop-update-toast";
  toast.setAttribute("role", "status");
  toast.setAttribute("aria-live", "polite");
  toast.hidden = true;
  const toastBody = document.createElement("div");
  toastBody.className = "toast-body";
  const toastIcon = document.createElement("span");
  toastIcon.className = "toast-icon";
  toastIcon.setAttribute("aria-hidden", "true");
  const toastText = document.createElement("span");
  toastText.className = "toast-text";
  const toastDismiss = document.createElement("button");
  toastDismiss.className = "toast-dismiss";
  toastDismiss.type = "button";
  toastDismiss.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>`;
  toastBody.append(toastIcon, toastText, toastDismiss);
  const toastProgress = document.createElement("div");
  toastProgress.className = "toast-progress";
  toastProgress.setAttribute("aria-hidden", "true");
  toastProgress.hidden = true;
  const toastProgressBar = document.createElement("div");
  toastProgressBar.className = "toast-progress-bar";
  toastProgress.append(toastProgressBar);
  const toastActions = document.createElement("div");
  toastActions.className = "toast-actions";
  const toastSecondary = document.createElement("button");
  toastSecondary.className = "toast-secondary";
  toastSecondary.type = "button";
  const toastAction = document.createElement("button");
  toastAction.className = "toast-action";
  toastAction.type = "button";
  toastActions.append(toastSecondary, toastAction);
  toast.append(toastBody, toastProgress, toastActions);
  const dismissToast = () => {
    if (latestStatus) {
      dismissedStage = `${latestStatus.version || ""}:${latestStatus.phase === "downloaded" ? "downloaded" : "progress"}`;
    }
    toast.hidden = true;
  };
  toastText.onclick = () => {
    void runCommand("open");
  };
  toastSecondary.onclick = () => {
    if (!latestStatus) {
      return;
    }
    if (latestStatus.phase === "downloaded") {
      dismissToast();
      return;
    }
    if (latestStatus.phase === "error" && latestStatus.version) {
      void runCommand("open");
      return;
    }
    const ver = latestStatus.version || "";
    autoRestartVersion = autoRestartVersion === ver ? "" : ver;
    render(latestStatus);
  };
  toastAction.onclick = () => {
    if (latestStatus?.phase === "error" && !!latestStatus?.version) {
      void runCommand("install-force");
      return;
    }
    void runCommand(latestStatus?.phase === "downloaded" ? "install" : "open");
  };
  toastDismiss.onclick = dismissToast;
  const syncToast = (status, description, iconMarkup, progress) => {
    if (!isMain) {
      return;
    }
    if (document.body && !toast.parentElement) {
      document.body.append(toast);
    }
    const { phase, version = "" } = status;
    if (phase === "downloaded" && version && autoRestartVersion === version) {
      autoRestartVersion = "";
      void runCommand("install");
      return;
    }
    const installError = phase === "error" && !!version;
    const active =
      ["available", "downloading", "downloaded", "installing"].includes(phase) ||
      installError;
    const stageKey = `${version}:${phase === "downloaded" || installError ? "downloaded" : "progress"}`;
    if (!active || (phase !== "installing" && !installError && dismissedStage === stageKey)) {
      toast.hidden = true;
      return;
    }
    toast.dataset.phase = phase;
    toast.hidden = false;
    toastIcon.innerHTML = iconMarkup;
    toastText.textContent = description;
    toastProgress.hidden = phase !== "downloading";
    toastProgressBar.style.width = `${progress}%`;
    toastDismiss.setAttribute("aria-label", t("Close"));
    toastDismiss.hidden = phase === "installing";
    const isDownloading = phase === "available" || phase === "downloading";
    const armed = isDownloading && !!version && autoRestartVersion === version;
    toastActions.hidden = phase === "installing";
    toastSecondary.hidden = phase === "installing";
    toastSecondary.setAttribute("aria-pressed", String(armed));
    toastSecondary.textContent =
      phase === "downloaded"
        ? t("Update on next restart")
        : installError
          ? t("Details")
          : armed
            ? t("Auto-restart on")
            : t("Auto-restart when ready");
    toastAction.hidden = phase === "installing";
    toastAction.textContent =
      phase === "downloaded"
        ? t("Restart and Install")
        : installError
          ? t("Restart without saving")
          : t("Details");
    toastAction.disabled = phase === "installing";
  };
  const render = (status) => {
    latestStatus = status;
    const { phase, version, percent = 0, errorMessage } = status;
    const installError = phase === "error" && !!version;
    const progress = Math.min(100, Math.max(0, Math.round(percent)));
    control.dataset.phase = phase;
    control.hidden =
      !["available", "downloading", "downloaded", "installing"].includes(
        phase,
      ) && !installError;
    if (control.hidden) {
      hideTooltip();
    }
    const states = {
      available: t("Preparing update {version}", { version }),
      downloading: t("Downloading {version} · {progress}%", { version, progress }),
      downloaded: t("Update {version} is ready. Restart Plasmic to install.", {
        version,
      }),
      installing: t("Saving your design and preparing to install…"),
      error: errorMessage?.key
        ? t(errorMessage.key, errorMessage.values)
        : t("Try again when your connection and design are ready."),
    };
    const description = states[phase] || t("Check for Updates");
    if (tooltip.textContent !== description) {
      tooltip.textContent = description;
      if (tooltip.matches(":popover-open")) {
        showTooltip();
      }
    }
    button.setAttribute("aria-label", description);
    const busy = ["available", "installing"].includes(phase);
    button.disabled = busy;
    button.setAttribute("aria-busy", String(busy));
    const iconMarkup = phase === "installing"
      ? `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path class="update-spinner" style="transform-origin:8px 8px" d="M8 2a6 6 0 1 1-6 6"/></svg>`
      : `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" data-icon="download"><path d="M8 2v8m-3-3 3 3 3-3M3 11v3h10v-3"/></svg>`;
    icon.innerHTML = iconMarkup;
    syncToast(status, description, iconMarkup, progress);
  };
  async function runCommand(action) {
    if (!isMain) {
      window.parent.postMessage(
        { channel: "plasmic-desktop-update-command", command: action },
        studioOrigin,
      );
      return;
    }
    try {
      sendStatus(await window.desktopUpdates.command(action));
    } catch {
      sendStatus({
        phase: "error",
        currentVersion: latestStatus?.currentVersion,
      });
    }
  }
  button.onclick = () => {
    hideTooltip();
    void runCommand("open");
  };
  let observedDocument;
  function place() {
    if (isMain && document.body && !toast.parentElement) {
      document.body.append(toast);
    }
    const uiDocument = isMain
      ? document
      : document.querySelector("iframe.__wab_studio-frame")?.contentDocument ||
        document;
    if (uiDocument !== observedDocument) {
      observer.disconnect();
      observer.observe(document, { childList: true, subtree: true });
      if (uiDocument !== document) {
        observer.observe(uiDocument, { childList: true, subtree: true });
      }
      observedDocument = uiDocument;
    }
    if (uiDocument.head && style.parentElement !== uiDocument.head) {
      uiDocument.head.append(style);
    }
    const parent = [
      ...uiDocument.querySelectorAll('[data-desktop-update-slot="header"]'),
    ].find((slot) =>
      slot.parentElement?.checkVisibility({ checkVisibilityCSS: true }),
    );
    if (!parent) {
      hideTooltip();
      control.remove();
      return;
    }
    if (control.parentElement === parent) {
      return;
    }
    hideTooltip();
    control.dataset.tooltipSide =
      parent.dataset.desktopUpdatePosition || "below";
    parent.append(control);
    if (latestStatus) {
      render(latestStatus);
    }
  }
  // place() queries slots and checks CSS visibility, which forces a style
  // recalculation. Run it at most once per frame, before that frame paints,
  // instead of after every batch of DOM changes.
  let placeScheduled = false;
  function schedulePlace() {
    if (typeof requestAnimationFrame !== "function") {
      place();
      return;
    }
    if (placeScheduled) {
      return;
    }
    placeScheduled = true;
    requestAnimationFrame(() => {
      placeScheduled = false;
      place();
    });
  }
  const observer = new MutationObserver(schedulePlace);
  document.addEventListener("load", schedulePlace, true);
  place();
  if (isMain) {
    subscribe(() => {
      sendLocale();
      if (latestStatus) {
        render(latestStatus);
      }
    });
    window.desktopUpdates.onStatus(sendStatus);
  }
  if (!isMain) {
    subscribe(() => {
      if (latestStatus) {
        render(latestStatus);
      }
    });
  }
  void runCommand("status");
})();
