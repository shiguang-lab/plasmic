const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const { createMcpGuide, MCP_GUIDE_VERSION } = require("../src/mcp-guide.cjs");
const { createAssetHandler } = require("../src/asset-handler.cjs");

const ORIGIN = "https://studio.example.test";
const flush = () => new Promise((resolve) => setImmediate(resolve));

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plasmic-mcp-guide-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeGuideFixture(t, overrides = {}) {
  const userData = overrides.userData || tempDir(t);
  const sent = [];
  let opened = 0;
  let identityReads = 0;
  let visible = overrides.visible ?? true;
  let mode = overrides.mode ?? "window";
  let url = overrides.url ?? `${ORIGIN}/projects`;
  let signedIn = overrides.signedIn ?? true;
  let clients = overrides.clients ?? [
    { id: "cursor", label: "Cursor", detected: true, enabled: false },
    { id: "claude", label: "Claude Code CLI", detected: true, enabled: false },
    { id: "codex", label: "Codex CLI", detected: true, enabled: false },
  ];
  const webContents = {
    isDestroyed: () => false,
    getURL: () => url,
    send: (channel, payload) => sent.push({ channel, payload }),
  };
  const win = {
    isDestroyed: () => false,
    isVisible: () => visible,
  };
  const studio = { webContents };
  const guide = createMcpGuide({
    userData,
    integrations: { status: () => clients },
    identity: {
      read: async () => {
        identityReads++;
        return signedIn ? { user: { id: "u1" } } : {};
      },
    },
    getStudio: () => studio,
    getWindow: () => win,
    getMode: () => mode,
    openMcpSettings: () => opened++,
    studioOrigin: ORIGIN,
  });
  return {
    userData,
    guide,
    sent,
    webContents,
    get opened() {
      return opened;
    },
    get identityReads() {
      return identityReads;
    },
    setVisible: (next) => {
      visible = next;
    },
    setMode: (next) => {
      mode = next;
    },
    setUrl: (next) => {
      url = next;
    },
    setSignedIn: (next) => {
      signedIn = next;
    },
    setClients: (next) => {
      clients = next;
    },
  };
}

test("mcp-guide shows for unconfigured users (with and without detected clients)", async (t) => {
  const f = makeGuideFixture(t);
  const first = await f.guide.refresh();
  assert.deepEqual(first, {
    visible: true,
    detectedCount: 3,
    detectedLabels: ["Cursor", "Claude Code CLI"],
  });
  assert.deepEqual(f.sent.at(-1), {
    channel: "desktop:mcp-guide-status",
    payload: first,
  });

  f.setClients([
    { id: "cursor", label: "Cursor", detected: false, enabled: false },
  ]);
  const noneDetected = await f.guide.refresh();
  assert.deepEqual(noneDetected, {
    visible: true,
    detectedCount: 0,
    detectedLabels: [],
  });
});

test("mcp-guide skips and persists dismissal when any client is already enabled", async (t) => {
  const f = makeGuideFixture(t, {
    clients: [
      { id: "codex", label: "Codex CLI", detected: true, enabled: true },
    ],
  });
  const status = await f.guide.refresh();
  assert.deepEqual(status, {
    visible: false,
    detectedCount: 0,
    detectedLabels: [],
  });
  const saved = JSON.parse(
    fs.readFileSync(path.join(f.userData, "mcp-guide.json"), "utf8"),
  );
  assert.equal(saved.dismissedVersion, MCP_GUIDE_VERSION);

  // Still hidden even if user later disables the client.
  f.setClients([
    { id: "codex", label: "Codex CLI", detected: true, enabled: false },
  ]);
  const again = makeGuideFixture(t, { userData: f.userData });
  assert.equal((await again.guide.refresh()).visible, false);
});

test("mcp-guide stays hidden on login page, signed-out, hidden window, island mode, or inactive view", async (t) => {
  const f = makeGuideFixture(t, { url: `${ORIGIN}/desktop/unified-login` });
  assert.equal((await f.guide.refresh()).visible, false);
  assert.equal(f.identityReads, 0);

  f.setUrl(`${ORIGIN}/projects`);
  f.setSignedIn(false);
  assert.equal((await f.guide.refresh()).visible, false);

  f.setSignedIn(true);
  f.setMode("island");
  assert.equal((await f.guide.refresh()).visible, false);

  f.setMode("window");
  f.setVisible(false);
  assert.equal((await f.guide.refresh()).visible, false);

  f.setVisible(true);
  const inactive = { isDestroyed: () => false, send: () => {} };
  assert.equal((await f.guide.refresh(inactive)).visible, false);
  assert.equal(fs.existsSync(path.join(f.userData, "mcp-guide.json")), false);
});

test("mcp-guide dismiss, open, and markConfigured persist across restarts", async (t) => {
  const f = makeGuideFixture(t);
  assert.equal((await f.guide.refresh()).visible, true);

  f.guide.open();
  assert.equal(f.opened, 1);
  assert.equal(f.sent.at(-1).payload.visible, false);

  const reloaded = makeGuideFixture(t, { userData: f.userData });
  assert.equal((await reloaded.guide.refresh()).visible, false);

  const f2 = makeGuideFixture(t);
  f2.guide.dismiss();
  assert.equal((await f2.guide.refresh()).visible, false);

  const f3 = makeGuideFixture(t);
  f3.guide.markConfigured();
  assert.equal((await f3.guide.refresh()).visible, false);
});

test("mcp-guide coalesces concurrent refreshes and retries transient identity change", async (t) => {
  const userData = tempDir(t);
  let calls = 0;
  const sent = [];
  const webContents = {
    isDestroyed: () => false,
    getURL: () => `${ORIGIN}/projects`,
    send: (channel, payload) => sent.push({ channel, payload }),
  };
  const guide = createMcpGuide({
    userData,
    integrations: {
      status: () => [
        { id: "cursor", label: "Cursor", detected: true, enabled: false },
      ],
    },
    identity: {
      read: async () => {
        calls++;
        if (calls === 1) {
          throw new Error("Desktop identity changed; retry the operation");
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { user: { id: "u1" } };
      },
    },
    getStudio: () => ({ webContents }),
    getWindow: () => ({ isDestroyed: () => false, isVisible: () => true }),
    getMode: () => "window",
    openMcpSettings: () => {},
    studioOrigin: ORIGIN,
  });
  const [a, b] = await Promise.all([guide.refresh(), guide.refresh()]);
  assert.equal(a.visible, true);
  assert.equal(b.visible, true);
  assert.equal(calls, 2);
});

test("mcp-guide-ui renders detected and fallback states, coexists with update toast, and supports i18n", async (t) => {
  const dom = new JSDOM(
    "<!doctype html><html><head></head><body><div id='plasmic-desktop-update-toast' hidden></div></body></html>",
    { runScripts: "outside-only" },
  );
  t.after(() => dom.window.close());

  let localeListener;
  const commands = [];
  let statusListener;
  const status = {
    visible: true,
    detectedCount: 3,
    detectedLabels: ["Cursor", "Claude Code CLI"],
  };
  dom.window.desktopEnvironment = {
    onUiLocale: (cb) => {
      localeListener = cb;
      return () => {};
    },
    getUiMessages: async () => ({ locale: "en", messages: {} }),
  };
  dom.window.desktopMcpGuide = {
    command: async (command) => {
      commands.push(command);
      if (command === "dismiss" || command === "open") {
        return { visible: false, detectedCount: 0, detectedLabels: [] };
      }
      return status;
    },
    onStatus: (cb) => {
      statusListener = cb;
      return () => {};
    },
  };
  for (const file of ["renderer-i18n.js", "mcp-guide-ui.js"]) {
    dom.window.eval(
      fs.readFileSync(path.join(__dirname, "../src", file), "utf8"),
    );
  }
  await flush();

  const card = dom.window.document.getElementById("plasmic-desktop-mcp-guide");
  assert.equal(card.hidden, false);
  assert.match(card.textContent, /Cursor, Claude Code CLI and 1 more/);
  assert.match(card.textContent, /Configure MCP/);
  assert.match(card.textContent, /Not now/);

  // Hide when update toast becomes visible, reappear when it hides.
  const updateToast = dom.window.document.getElementById(
    "plasmic-desktop-update-toast",
  );
  updateToast.hidden = false;
  await flush();
  assert.equal(card.hidden, true);
  updateToast.hidden = true;
  await flush();
  assert.equal(card.hidden, false);

  // When no clients are detected, still show the Configure MCP action.
  statusListener({ visible: true, detectedCount: 0, detectedLabels: [] });
  assert.equal(card.hidden, false);
  assert.match(
    card.textContent,
    /Connect AI coding tools to read and edit your open designs directly\./,
  );
  assert.match(card.textContent, /Configure MCP/);

  // Live locale switch.
  localeListener({
    locale: "zh-CN",
    messages: {
      "Connect AI tools via MCP": "通过 MCP 连接 AI 工具",
      "Connect AI coding tools to read and edit your open designs directly.":
        "配置 MCP 后，可让 AI 工具直接读取和编辑你当前打开的设计稿。",
      "Not now": "暂不提醒",
      "Configure MCP": "去配置",
      Close: "关闭",
    },
  });
  assert.match(card.textContent, /通过 MCP 连接 AI 工具/);
  assert.match(card.textContent, /去配置/);
  assert.match(card.textContent, /暂不提醒/);

  card.querySelector(".guide-action").click();
  await flush();
  assert.deepEqual(commands, ["status", "open"]);
  assert.equal(card.hidden, true);
});

test("asset-handler serves and injects mcp-guide-ui.js on studio index.html only", async (t) => {
  const root = tempDir(t);
  fs.writeFileSync(
    path.join(root, "index.html"),
    "<html><head></head><body></body></html>",
  );
  fs.mkdirSync(path.join(root, "static"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "static/host.html"),
    "<html><head></head><body></body></html>",
  );
  const mcpGuideUiPath = path.join(root, "mcp-guide-ui.js");
  fs.writeFileSync(mcpGuideUiPath, "window.mcpGuideUiLoaded = true;");

  const handler = createAssetHandler({
    root,
    studioOrigin: ORIGIN,
    canvasOrigin: "https://canvas.example.test",
    mcpGuideUiPath,
  });

  const indexRes = await handler(new Request(`${ORIGIN}/index.html`));
  const indexHtml = await indexRes.text();
  assert.match(indexHtml, /\/static\/desktop\/mcp-guide-ui\.js/);

  const hostRes = await handler(new Request(`${ORIGIN}/static/host.html`));
  const hostHtml = await hostRes.text();
  assert.doesNotMatch(hostHtml, /mcp-guide-ui\.js/);

  const scriptRes = await handler(
    new Request(`${ORIGIN}/static/desktop/mcp-guide-ui.js`),
  );
  assert.equal(scriptRes.status, 200);
  assert.equal(await scriptRes.text(), "window.mcpGuideUiLoaded = true;");
});
