const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const { EventEmitter } = require("node:events");
function setup() {
  let handle, copied;
  const windows = [];
  const parent = { webContents: {} };
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      assert.equal(options.webPreferences.devTools, false);
      super();
      this.options = options;
      this.focused = 0;
      this.webContents = new EventEmitter();
      this.webContents.mainFrame = { url: "" };
      this.webContents.setWindowOpenHandler = (handler) => {
        this.openHandler = handler;
      };
      windows.push(this);
    }
    isDestroyed() {
      return false;
    }
    setMenu(menu) {
      this.menu = menu;
    }
    loadURL(url) {
      this.webContents.mainFrame.url = url;
    }
    focus() {
      this.focused++;
    }
    show() {
      this.shown = true;
    }
    close() {
      this.emit("closed");
    }
  }
  const source = fs.readFileSync(
    require.resolve("../src/mcp-settings.cjs"),
    "utf8",
  );
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module,
    setTimeout,
    clearTimeout,
    __dirname: require("node:path").dirname(
      require.resolve("../src/mcp-settings.cjs"),
    ),
    require: (name) =>
      name === "electron"
        ? {
            app: { isPackaged: true },
            BrowserWindow,
            ipcMain: {
              handle: (_, callback) => {
                handle = callback;
              },
            },
            clipboard: {
              writeText: (text) => {
                copied = text;
              },
            },
          }
        : require(name),
  });
  const clients = [{ id: "codex", enabled: false }];
  const integrations = {
    status: () => clients,
    customConfig: () => "fixture",
    set: () => clients,
  };
  const appearance =
    require("../src/ui-appearance.cjs").createDesktopAppearance();
  const sent = [];
  const open = module.exports.createMcpSettings(
    integrations,
    () => parent,
    {
      snapshot: () => ({ locale: "en", messages: {} }),
      subscribe: () => {},
    },
    appearance,
    () => configured++,
  );
  let configured = 0;
  open();
  const window = windows[0];
  window.webContents.send = (...args) => sent.push(args);
  const event = {
    sender: window.webContents,
    senderFrame: window.webContents.mainFrame,
  };
  return {
    handle,
    appearance,
    sent,
    event,
    open,
    clients,
    windows,
    parent,
    copied: () => copied,
    configured: () => configured,
  };
}
test("opens one isolated Electron modal, reuses it, and accepts IPC only from its settings page", () => {
  const s = setup();
  const window = s.windows[0];
  assert.equal(window.options.parent, s.parent);
  assert.equal(window.options.modal, true);
  assert.equal(window.options.webPreferences.sandbox, true);
  assert.equal(window.options.webPreferences.nodeIntegration, false);
  s.open();
  assert.equal(s.windows.length, 1);
  assert.equal(window.focused, 1);
  assert.throws(
    () => s.handle({ ...s.event, sender: s.parent.webContents }, "get"),
    /Invalid/,
  );
  assert.throws(
    () =>
      s.handle(
        { ...s.event, senderFrame: { url: s.event.senderFrame.url } },
        "get",
      ),
    /Invalid/,
  );
  const page = s.event.senderFrame.url;
  s.event.senderFrame.url = "https://studio.example.org/";
  assert.throws(() => s.handle(s.event, "get"), /Invalid/);
  s.event.senderFrame.url = page;
  assert.equal(s.handle(s.event, "close"), true);
  assert.throws(() => s.handle(s.event, "get"), /Invalid/);
  s.open();
  assert.equal(s.windows.length, 2);
});
test("settings read and update clients and copy config without exposing removed commands", () => {
  const s = setup();
  assert.equal(s.handle(s.event, "get").clients, s.clients);
  assert.equal(
    s.handle(s.event, "set", { id: "codex", enabled: true }).clients,
    s.clients,
  );
  assert.equal(s.configured(), 1);
  assert.equal(
    s.handle(s.event, "set", { id: "codex", enabled: false }).clients,
    s.clients,
  );
  assert.equal(s.configured(), 1);
  assert.equal(s.handle(s.event, "copy"), true);
  assert.equal(s.copied(), "fixture");
  assert.throws(
    () => s.handle(s.event, "image-set", {}),
    /Invalid MCP settings command/,
  );
});

test("shares Studio appearance with the existing native dialog and protects its theme IPC", () => {
  const s = setup();
  assert.equal(s.handle(s.event, "appearance"), "dark");
  assert.equal(
    s.windows[0].options.webPreferences.additionalArguments.join(","),
    "--shiguang-ui-appearance=dark",
  );
  s.appearance.set("light");
  assert.equal(s.handle(s.event, "appearance"), "light");
  assert.deepEqual(s.sent, [["desktop:ui-appearance", "light"]]);
  assert.throws(
    () =>
      s.handle(
        { ...s.event, senderFrame: { url: "https://example.com" } },
        "appearance",
      ),
    /Invalid MCP settings page/,
  );
});

test("configuration failures show concise summaries and retain full local diagnostics", async (t) => {
  const { JSDOM } = require("jsdom");
  const dom = new JSDOM('<h1 id="title" tabindex="-1"></h1><div id="clients"></div><div id="notice"></div><button id="close"></button><button id="copy"></button>', { runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const detail = "PRIVATE_DIAGNOSTIC:" + "server stack trace\n".repeat(2000);
  const logs = [];
  dom.window.console.error = (...args) => logs.push(args);
  dom.window.desktopUiI18n = { t: (key) => key, subscribe: () => {} };
  const item = { id: "client", label: "Client", enabled: false, error: detail };
  dom.window.mcpSettings = {
    get: async () => ({ clients: [item] }),
    set: async () => ({ clients: [item], error: detail }),
    close: () => {}, copy: async () => {},
  };
  dom.window.eval(fs.readFileSync(require.resolve("../src/mcp-settings-renderer.js"), "utf8"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(dom.window.document.activeElement, dom.window.document.body, "opening settings must not move focus to an internal control");
  assert.equal(dom.window.document.querySelector(".detail").textContent, "MCP configuration unavailable.");
  dom.window.document.querySelector('[role="switch"]').click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(dom.window.document.activeElement, dom.window.document.body, "updating configuration must not focus the recreated action button");
  assert.equal(dom.window.document.getElementById("notice").textContent, "Could not update MCP configuration.");
  assert.ok(!dom.window.document.body.textContent.includes("PRIVATE_DIAGNOSTIC"));
  assert.ok(logs.some((args) => args.includes(detail)));
});

test("known configuration errors display their translated reason while initial close focus moves to the dialog", async (t) => {
  const { JSDOM } = require("jsdom");
  const conflict = "A different configuration with the same name already exists. It was not overwritten.";
  const dom = new JSDOM('<div class="dialog" tabindex="-1"><h1 id="title"></h1><button id="close"></button><div id="clients"></div><div id="notice"></div><button id="copy"></button></div>', { runScripts: "outside-only" });
  t.after(() => dom.window.close());
  dom.window.console.error = () => {};
  dom.window.desktopUiI18n = { t: (key) => `tr:${key}`, subscribe: () => {} };
  dom.window.mcpSettings = {
    get: async () => ({
      clients: [{ id: "claude", label: "Claude", enabled: false, error: conflict }],
    }),
    set: async () => ({ clients: [] }),
    close: () => {}, copy: async () => {},
  };
  dom.window.eval(fs.readFileSync(require.resolve("../src/mcp-settings-renderer.js"), "utf8"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(dom.window.document.querySelector(".detail").textContent, `tr:${conflict}`);
  dom.window.document.getElementById("close").focus();
  assert.equal(dom.window.document.activeElement, dom.window.document.querySelector(".dialog"));
  dom.window.document.getElementById("close").focus();
  assert.equal(dom.window.document.activeElement, dom.window.document.getElementById("close"));
});
