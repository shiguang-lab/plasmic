const { app, BrowserWindow, ipcMain, clipboard } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
function createMcpSettings(
  integrations,
  getParent,
  i18n,
  appearance,
  onConfigured = () => {},
) {
  let window;
  let readyToShow = false;
  let initialLocaleSent = false;
  let initialDataSent = false;
  let shown = false;
  let showFallback;
  const showWindow = () => {
    if (shown || !window || window.isDestroyed()) return;
    shown = true;
    if (showFallback !== undefined) {
      clearTimeout(showFallback);
      showFallback = undefined;
    }
    window.show();
  };
  const maybeShow = () => {
    if (readyToShow && initialLocaleSent && initialDataSent) {
      showWindow();
    }
  };
  const page = pathToFileURL(path.join(__dirname, "mcp-settings.html")).href;
  ipcMain.handle("desktop:mcp-settings", (event, command, input) => {
    if (
      !window ||
      event.sender !== window.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      event.senderFrame.url !== page
    ) {
      throw new Error("Invalid MCP settings page");
    }
    if (command === "appearance") {
      return appearance.snapshot();
    }
    if (command === "locale") {
      initialLocaleSent = true;
      setTimeout(maybeShow, 0);
      return i18n.snapshot();
    }
    if (command === "get") {
      initialDataSent = true;
      setTimeout(maybeShow, 0);
      return {
        clients: integrations.status(),
      };
    }
    if (command === "set") {
      try {
        const clients = integrations.set(input?.id, input?.enabled);
        if (input?.enabled === true) {
          onConfigured();
        }
        return { clients };
      } catch (error) {
        return { clients: integrations.status(), error: error.message };
      }
    }
    if (command === "copy") {
      clipboard.writeText(integrations.customConfig());
      return true;
    }
    if (command === "copy-prompt") {
      const promptKey =
        "Use the plasmic-desktop MCP server to inspect my currently open design page.";
      const text =
        typeof i18n.t === "function"
          ? i18n.t(promptKey)
          : (i18n.snapshot()?.messages?.[promptKey] ?? promptKey);
      clipboard.writeText(text);
      return true;
    }
    if (command === "close") {
      window.close();
      return true;
    }
    throw new Error("Invalid MCP settings command");
  });
  i18n.subscribe(() => {
    if (window && !window.isDestroyed()) {
      window.webContents.send("desktop:ui-locale", i18n.snapshot());
    }
  });
  appearance.subscribe((value) => {
    if (window && !window.isDestroyed()) {
      window.webContents.send("desktop:ui-appearance", value);
    }
  });
  return () => {
    if (window) {
      window.focus();
      return;
    }
    readyToShow = false;
    initialLocaleSent = false;
    initialDataSent = false;
    shown = false;
    window = new BrowserWindow({
      parent: getParent(),
      modal: true,
      width: 760,
      height: 660,
      minWidth: 420,
      minHeight: 420,
      title: "MCP",
      backgroundColor: "#00000000",
      show: false,
      frame: false,
      transparent: true,
      roundedCorners: false,
      autoHideMenuBar: true,
      webPreferences: {
        devTools: !app.isPackaged,
        preload: path.join(__dirname, "mcp-settings-preload.cjs"),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        additionalArguments: [
          `--shiguang-ui-appearance=${appearance.snapshot()}`,
        ],
      },
    });
    window.setMenu(null);
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.on("will-attach-webview", (event) =>
      event.preventDefault(),
    );
    window.once("ready-to-show", () => {
      readyToShow = true;
      maybeShow();
      if (!shown && showFallback === undefined) {
        showFallback = setTimeout(showWindow, 300);
      }
    });
    window.once("closed", () => {
      if (showFallback !== undefined) {
        clearTimeout(showFallback);
        showFallback = undefined;
      }
      window = undefined;
    });
    void window.loadURL(page);
  };
}
module.exports = { createMcpSettings };
