const fs = require("node:fs");
const path = require("node:path");

const MCP_GUIDE_VERSION = 1;
const MAX_CLIENT_LABELS = 2;

function readState(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    const dismissedVersion =
      parsed &&
      typeof parsed === "object" &&
      Number.isInteger(parsed.dismissedVersion) &&
      parsed.dismissedVersion > 0
        ? parsed.dismissedVersion
        : 0;
    return { dismissedVersion };
  } catch {
    return { dismissedVersion: 0 };
  }
}

function writeState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + ".tmp";
  try {
    fs.writeFileSync(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) {
      fs.unlinkSync(temporary);
    }
  }
}

function hiddenState() {
  return { visible: false, detectedCount: 0, detectedLabels: [] };
}

function createMcpGuide({
  userData,
  integrations,
  identity,
  getStudio,
  getWindow,
  getMode,
  openMcpSettings,
  studioOrigin,
}) {
  const file = path.join(userData, "mcp-guide.json");
  let state = readState(file);
  let lastSnapshot = hiddenState();
  let stateEpoch = 0;
  let pendingEval;
  let retryTimer;

  function clearRetry() {
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
  }

  function scheduleRetry() {
    if (
      retryTimer !== undefined ||
      state.dismissedVersion >= MCP_GUIDE_VERSION
    ) {
      return;
    }
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void refresh();
    }, 1000);
    retryTimer.unref?.();
  }

  function persistDismissed() {
    if (state.dismissedVersion >= MCP_GUIDE_VERSION) {
      return;
    }
    state = { dismissedVersion: MCP_GUIDE_VERSION };
    try {
      writeState(file, state);
    } catch (error) {
      console.warn("Cannot save MCP guide state:", error.message);
    }
  }

  function isEligibleUrl(rawUrl) {
    if (!rawUrl) {
      return false;
    }
    try {
      const url = new URL(rawUrl);
      return (
        url.origin === studioOrigin && !url.pathname.startsWith("/desktop/")
      );
    } catch {
      return false;
    }
  }

  function broadcast(next, targetContents) {
    lastSnapshot = next;
    const contents = targetContents || getStudio()?.webContents;
    if (contents && !contents.isDestroyed()) {
      contents.send("desktop:mcp-guide-status", next);
    }
  }

  async function readSignedIn() {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const info = await identity.read();
        return {
          ok: true,
          signedIn: typeof info?.user?.id === "string" && info.user.id.length > 0,
        };
      } catch (error) {
        if (
          attempt === 0 &&
          /identity changed|sign-in is changing/i.test(error?.message || "")
        ) {
          continue;
        }
        return { ok: false, signedIn: false };
      }
    }
    return { ok: false, signedIn: false };
  }

  async function evaluate() {
    if (state.dismissedVersion >= MCP_GUIDE_VERSION) {
      clearRetry();
      return hiddenState();
    }
    const win = getWindow();
    const studio = getStudio();
    if (
      !win ||
      win.isDestroyed() ||
      !win.isVisible() ||
      getMode() === "island" ||
      !studio?.webContents ||
      studio.webContents.isDestroyed()
    ) {
      return hiddenState();
    }
    if (!isEligibleUrl(studio.webContents.getURL())) {
      return hiddenState();
    }
    const auth = await readSignedIn();
    if (!auth.ok) {
      scheduleRetry();
      return hiddenState();
    }
    if (!auth.signedIn) {
      clearRetry();
      return hiddenState();
    }
    clearRetry();
    let clients = [];
    try {
      clients = integrations.status();
    } catch {
      return hiddenState();
    }
    if (clients.some((client) => client.enabled)) {
      persistDismissed();
      return hiddenState();
    }
    const detected = clients
      .filter((client) => client.detected && !client.enabled)
      .map((client) => client.label);
    return {
      visible: true,
      detectedCount: detected.length,
      detectedLabels: detected.slice(0, MAX_CLIENT_LABELS),
    };
  }

  async function refresh(targetContents) {
    const active = getStudio()?.webContents;
    if (targetContents && targetContents !== active) {
      const hidden = hiddenState();
      if (!targetContents.isDestroyed()) {
        targetContents.send("desktop:mcp-guide-status", hidden);
      }
      return hidden;
    }
    if (pendingEval) {
      return pendingEval;
    }
    const epoch = stateEpoch;
    pendingEval = evaluate()
      .then((next) => {
        if (epoch !== stateEpoch) {
          return lastSnapshot;
        }
        broadcast(next, getStudio()?.webContents);
        return next;
      })
      .finally(() => {
        pendingEval = undefined;
      });
    return pendingEval;
  }

  function dismiss() {
    stateEpoch++;
    clearRetry();
    persistDismissed();
    const next = hiddenState();
    broadcast(next);
    return next;
  }

  function open() {
    const next = dismiss();
    openMcpSettings();
    return next;
  }

  function markConfigured() {
    return dismiss();
  }

  return {
    version: MCP_GUIDE_VERSION,
    snapshot: () => lastSnapshot,
    refresh,
    dismiss,
    open,
    markConfigured,
  };
}

module.exports = { createMcpGuide, MCP_GUIDE_VERSION };
