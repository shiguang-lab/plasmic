const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const toml = require("smol-toml");
const jsonc = require("jsonc-parser");
const { McpIntegrations, NAME } = require("../src/mcp-integrations.cjs");
function fixture(t, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "plasmic-integrations-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const options = {
    home: root,
    userData: path.join(root, "profile"),
    env: {},
    platform: "darwin",
    command: "/Applications/Plasmic.app/Contents/MacOS/Plasmic",
    args: ["--mcp"],
    ...extra,
  };
  return { options, manager: new McpIntegrations(options) };
}
function save(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
for (const id of [
  "claude",
  "codex",
  "gemini",
  "antigravity",
  "opencode",
  "kiro",
  "claude-desktop",
  "cursor",
  "windsurf",
  "vscode",
  "qoder",
  "qoder-cn",
  "qwen",
  "workbuddy",
  "factory",
  "copilot",
  "cline",
  "cline-cli",
  "zed",
]) {
  test(`${id}: register, restore with moved executable, and remove only Plasmic`, (t) => {
    const { manager, options } = fixture(t);
    const file = manager.clients.find((c) => c.id === id).file;
    const key =
      id === "codex"
        ? "mcp_servers"
        : id === "opencode"
          ? "mcp"
          : id === "vscode"
            ? "servers"
            : id === "zed"
              ? "context_servers"
              : "mcpServers";
    const original =
      id === "codex"
        ? '# Keep this comment\nmodel = "example"\n[mcp_servers.other]\ncommand = "other"\n'
        : '{\n// Keep this comment\n"theme":"dark", "' +
          key +
          '":{"other":{"command":"other"}}\n}';
    save(file, original);
    manager.set(id, true);
    const parse = (text) =>
      id === "codex" ? toml.parse(text) : jsonc.parse(text);
    let content = fs.readFileSync(file, "utf8");
    assert.match(content, /Keep this comment/);
    assert.deepEqual({ ...parse(content)[key][NAME] }, manager.entry(id));
    const moved = new McpIntegrations({ ...options, command: "/new/Plasmic" });
    moved.restore();
    assert.deepEqual(
      { ...parse(fs.readFileSync(file, "utf8"))[key][NAME] },
      moved.entry(id),
    );
    assert.equal(moved.status().find((c) => c.id === id).enabled, true);
    moved.set(id, false);
    content = fs.readFileSync(file, "utf8");
    assert.match(content, /Keep this comment/);
    assert.equal(parse(content)[key][NAME], undefined);
    assert.deepEqual({ ...parse(content)[key].other }, { command: "other" });
    assert.equal(new McpIntegrations(options).preferences[id].enabled, false);
  });
}
test("conflicting entries and invalid config are never overwritten", (t) => {
  const { manager } = fixture(t);
  const file = manager.clients[0].file;
  for (const original of [
    '{"mcpServers":{"plasmic-desktop":{"command":"someone-else"}}}',
    '{"broken":',
    '{"mcpServers":[]}',
    "[]",
  ]) {
    save(file, original);
    assert.throws(() => manager.set("claude", true));
    assert.throws(() => manager.set("claude", false));
    assert.equal(fs.readFileSync(file, "utf8"), original);
    assert.ok(manager.status()[0].error);
  }
});
test("TOML managed block cannot remove unrelated settings", (t) => {
  const { manager } = fixture(t);
  const file = manager.clients[1].file;
  manager.set("codex", true);
  const text = fs
    .readFileSync(file, "utf8")
    .replace(
      "# END Plasmic Desktop MCP",
      '[other]\nsecret = "preserve"\n# END Plasmic Desktop MCP',
    );
  save(file, text);
  assert.throws(() => manager.set("codex", false), /other settings/);
  assert.equal(fs.readFileSync(file, "utf8"), text);
});
test("startup does not register clients without an explicit selection", (t) => {
  const { manager } = fixture(t);
  manager.restore();
  for (const client of manager.clients) {
    assert.equal(fs.existsSync(client.file), false);
  }
  assert.throws(() => manager.set("unknown", true));
  assert.throws(() => manager.set("codex", "true"));
});
test("restore repairs selected missing configuration and leaves unselected clients alone", (t) => {
  const { manager, options } = fixture(t);
  manager.set("gemini", true);
  const file = manager.clients[2].file;
  fs.unlinkSync(file);
  const next = new McpIntegrations(options);
  next.restore();
  assert.equal(next.status()[2].enabled, true);
  assert.equal(fs.existsSync(manager.clients[0].file), false);
});
test("OpenCode JSONC comments and other settings survive, custom config has no secrets", (t) => {
  const { manager, options } = fixture(t);
  const file = manager.clients[4].file + "c";
  save(
    file,
    '{ // comment\n"mcp":{"other":{"type":"remote","url":"https://example.test"}}, "theme":"dark", }',
  );
  const next = new McpIntegrations(options);
  next.set("opencode", true);
  assert.match(fs.readFileSync(file, "utf8"), /\/\/ comment/);
  assert.deepEqual(
    jsonc.parse(fs.readFileSync(file, "utf8")).mcp[NAME].command,
    [options.command, "--mcp"],
  );
  assert.deepEqual(JSON.parse(next.customConfig()), {
    mcpServers: { [NAME]: { command: options.command, args: ["--mcp"] } },
  });
});
test("platform-specific paths and documented environment overrides", (t) => {
  const { manager } = fixture(t, {
    platform: "win32",
    env: {
      APPDATA: "/roaming",
      CODEX_HOME: "/codex-home",
      XDG_CONFIG_HOME: "/xdg",
    },
  });
  assert.equal(
    manager.clients[1].file,
    path.join("/codex-home", "config.toml"),
  );
  assert.equal(
    manager.clients[4].file,
    path.join("/xdg", "opencode", "opencode.json"),
  );
  assert.equal(
    manager.clients[6].file,
    path.join("/roaming", "Claude", "claude_desktop_config.json"),
  );
  assert.equal(
    manager.clients.find((c) => c.id === "cursor").file,
    path.join(manager.clients.find((c) => c.id === "claude").file, "..", ".cursor/mcp.json"),
  );
  assert.equal(
    manager.clients.find((c) => c.id === "windsurf").file,
    path.join(manager.clients.find((c) => c.id === "claude").file, "..", ".codeium/windsurf/mcp_config.json"),
  );
  assert.equal(
    manager.clients.find((c) => c.id === "vscode").file,
    path.join("/roaming", "Code", "User", "mcp.json"),
  );
  const winExtra = fixture(t, {
    platform: "win32",
    env: {
      APPDATA: "/roaming",
      COPILOT_HOME: "/copilot-home",
      CLINE_MCP_SETTINGS_PATH: "/custom-cline/mcp.json",
    },
  }).manager;
  assert.equal(
    winExtra.clients.find((c) => c.id === "copilot").file,
    path.join("/copilot-home", "mcp-config.json"),
  );
  assert.equal(
    winExtra.clients.find((c) => c.id === "cline").file,
    path.join(
      "/roaming",
      "Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json",
    ),
  );
  assert.equal(
    winExtra.clients.find((c) => c.id === "cline-cli").file,
    path.resolve("/custom-cline/mcp.json"),
  );
  assert.equal(
    winExtra.clients.find((c) => c.id === "zed").file,
    path.join("/roaming", "Zed/settings.json"),
  );
  assert.equal(
    winExtra.clients.find((c) => c.id === "goose").file,
    path.join("/roaming", "Block/goose/config/config.yaml"),
  );
  const linux = fixture(t, { platform: "linux", env: { XDG_CONFIG_HOME: "/xdg" } }).manager;
  assert.throws(() => linux.set("claude-desktop", true), /Linux/);
  assert.equal(
    linux.clients.find((c) => c.id === "vscode").file,
    path.join("/xdg", "Code/User/mcp.json"),
  );
  assert.equal(
    linux.clients.find((c) => c.id === "cline").file,
    path.join(
      "/xdg",
      "Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json",
    ),
  );
  assert.equal(
    linux.clients.find((c) => c.id === "zed").file,
    path.join("/xdg", "zed/settings.json"),
  );
  assert.equal(
    linux.clients.find((c) => c.id === "goose").file,
    path.join("/xdg", "goose/config.yaml"),
  );
});
test("startup reports a failed restoration instead of marking it successful", (t) => {
  const { manager, options } = fixture(t);
  manager.set("codex", true);
  const file = manager.clients[1].file;
  const text = fs
    .readFileSync(file, "utf8")
    .replace("# BEGIN Plasmic Desktop MCP\n", "")
    .replace("# END Plasmic Desktop MCP\n", "");
  save(file, text);
  const moved = new McpIntegrations({ ...options, command: "/moved/app" });
  moved.restore();
  assert.match(moved.status()[1].error, /managed manually/);
  assert.equal(fs.readFileSync(file, "utf8"), text);
});
test("Codex existing explicit parent table is not redefined", (t) => {
  const { manager } = fixture(t);
  const file = manager.clients[1].file;
  const original =
    '# keep\n[mcp_servers]\n[mcp_servers.other]\ncommand = "other"\n';
  save(file, original);
  manager.set("codex", true);
  assert.deepEqual(
    { ...toml.parse(fs.readFileSync(file, "utf8")).mcp_servers[NAME] },
    manager.entry("codex"),
  );
  manager.set("codex", false);
  assert.equal(fs.readFileSync(file, "utf8"), original);
});


test("DSH desktop profile registers once, restores a moved executable, and removes only its plugin", (t) => {
  const YAML = require("yaml");
  const { manager, options } = fixture(t);
  const client = manager.clients.find((item) => item.id === "dsh");
  assert.equal(client.label, "DeepSeek Harness");
  assert.equal(client.file, path.join(options.home, ".dsh/profiles/desktop/cordis.patch.yml"));
  const original = `# Keep profile comments
- id: agent-default-model
  name: '@deepseek-ai/dsh-agent-default-model'
  config:
    provider: example
    model: example
- insert:
    - id: other-mcp
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        transport: stdio
        serverName: other
        command: other
    - id: conditional
      name: other-plugin
      disabled: !!js "!ctx.get('example')"
`;
  const parse = () => YAML.parse(fs.readFileSync(client.file, "utf8"), { customTags: [{ tag: "tag:yaml.org,2002:js", resolve: (value) => value }] });
  const rows = () => parse().flatMap((patch) => patch.insert || []);
  save(client.file, original);
  manager.set("dsh", true); manager.set("dsh", true);
  assert.equal(rows().filter((row) => row.config?.serverName === NAME).length, 1);
  assert.deepEqual(rows().find((row) => row.id === NAME), { id: NAME, name: "@deepseek-ai/dsh-mcp-client", config: manager.entry("dsh") });
  assert.equal(manager.status().find((item) => item.id === "dsh").enabled, true);
  assert.match(fs.readFileSync(client.file, "utf8"), /!!js/);
  const moved = new McpIntegrations({ ...options, command: "/new/Plasmic" });
  moved.restore();
  assert.equal(rows().find((row) => row.id === NAME).config.command, "/new/Plasmic");
  moved.set("dsh", false);
  assert.deepEqual(parse(), YAML.parse(original, { customTags: [{ tag: "tag:yaml.org,2002:js", resolve: (value) => value }] }));
  assert.match(fs.readFileSync(client.file, "utf8"), /Keep profile comments/);
});

test("DSH creates an empty patch list and honors DSH_HOME without touching other profiles", (t) => {
  for (const [value, relative] of [["~/custom-dsh", "custom-dsh"], ["  ", ".dsh"]]) {
    const { manager, options } = fixture(t, { env: { DSH_HOME: value } });
    const client = manager.clients.find((item) => item.id === "dsh");
    assert.equal(client.file, path.join(options.home, relative, "profiles/desktop/cordis.patch.yml"));
    manager.set("dsh", true);
    assert.equal(manager.status().find((item) => item.id === "dsh").enabled, true);
    assert.equal(fs.existsSync(path.join(options.home, relative, "profiles/headless/cordis.patch.yml")), false);
    manager.set("dsh", false);
    assert.deepEqual(require("yaml").parse(fs.readFileSync(client.file, "utf8")), []);
  }
});

test("DSH rejects malformed, duplicate, disabled and conflicting profile entries without overwriting", (t) => {
  const { manager } = fixture(t);
  const file = manager.clients.find((item) => item.id === "dsh").file;
  const YAML = require("yaml");
  const row = { id: NAME, name: "@deepseek-ai/dsh-mcp-client", config: manager.entry("dsh") };
  for (const original of [
    "mcpServers: {}\n", "[broken", YAML.stringify([{ insert: [row, row] }]),
    YAML.stringify([{ insert: [{ ...row, disabled: true }] }]),
    YAML.stringify([{ insert: [{ ...row, id: "manual-server" }] }]),
    YAML.stringify([{ insert: [{ ...row, config: { ...row.config, command: "other" } }] }]),
  ]) {
    save(file, original);
    assert.throws(() => manager.set("dsh", true));
    assert.throws(() => manager.set("dsh", false));
    assert.equal(fs.readFileSync(file, "utf8"), original);
    assert.ok(manager.status().find((item) => item.id === "dsh").error);
  }
});

test("Goose YAML config registers, preserves comments/other extensions, restores, and rejects conflicts", (t) => {
  const YAML = require("yaml");
  const { manager, options } = fixture(t);
  const client = manager.clients.find((item) => item.id === "goose");
  const original = `# Goose settings
GOOSE_MODEL: gpt-4o
extensions:
  other:
    name: Other
    type: stdio
    cmd: other
    args: []
    enabled: true
`;
  save(client.file, original);
  manager.set("goose", true);
  let doc = YAML.parse(fs.readFileSync(client.file, "utf8"));
  assert.match(fs.readFileSync(client.file, "utf8"), /# Goose settings/);
  assert.deepEqual(doc.extensions[NAME], manager.entry("goose"));
  assert.equal(doc.extensions.other.cmd, "other");
  assert.equal(manager.status().find((item) => item.id === "goose").enabled, true);
  const moved = new McpIntegrations({ ...options, command: "/moved/Plasmic" });
  moved.restore();
  doc = YAML.parse(fs.readFileSync(client.file, "utf8"));
  assert.equal(doc.extensions[NAME].cmd, "/moved/Plasmic");
  moved.set("goose", false);
  doc = YAML.parse(fs.readFileSync(client.file, "utf8"));
  assert.equal(doc.extensions[NAME], undefined);
  assert.equal(doc.extensions.other.cmd, "other");
  const conflict = YAML.stringify({
    extensions: { [NAME]: { name: "Manual", type: "stdio", cmd: "custom", args: [], enabled: true } },
  });
  save(client.file, conflict);
  assert.throws(() => manager.set("goose", true));
  assert.throws(() => manager.set("goose", false));
  assert.equal(fs.readFileSync(client.file, "utf8"), conflict);
  assert.ok(manager.status().find((item) => item.id === "goose").error);
  const invalid = "extensions: []\n";
  save(client.file, invalid);
  assert.throws(() => manager.set("goose", true));
  assert.equal(fs.readFileSync(client.file, "utf8"), invalid);
});

test("detect reports installed clients without modifying files", (t) => {
  const { manager, options } = fixture(t);
  assert.equal(manager.status().every((item) => item.detected === false), true);
  fs.mkdirSync(path.join(options.home, ".cursor"), { recursive: true });
  fs.mkdirSync(path.join(options.home, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(options.home, ".cline"), { recursive: true });
  fs.mkdirSync(path.join(options.home, ".dsh"), { recursive: true });
  const statuses = Object.fromEntries(
    manager.status().map((item) => [item.id, item.detected]),
  );
  assert.equal(statuses.cursor, true);
  assert.equal(statuses.claude, true);
  assert.equal(statuses["cline-cli"], true);
  assert.equal(statuses.dsh, true);
  assert.equal(statuses.windsurf, false);
  assert.equal(statuses.qoder, false);
  assert.equal(
    fs.existsSync(path.join(options.home, ".cursor/mcp.json")),
    false,
  );
  const linux = fixture(t, { platform: "linux", home: options.home }).manager;
  assert.equal(
    linux.status().find((item) => item.id === "claude-desktop").detected,
    false,
  );
});

test("legacy macOS --mcp entries from the same app bundle are recognized without allowing unrelated commands", (t) => {
  const { manager } = fixture(t, {
    command: "/Applications/Plasmic.app/Contents/Resources/mcp/plasmic-mcp",
    args: [],
  });
  const legacy = {
    command: "/Applications/Plasmic.app/Contents/MacOS/Plasmic",
    args: ["--mcp"],
  };
  save(
    manager.clients.find((c) => c.id === "claude").file,
    JSON.stringify({ mcpServers: { [NAME]: legacy } }),
  );
  save(
    manager.clients.find((c) => c.id === "antigravity").file,
    JSON.stringify({ mcpServers: { [NAME]: legacy } }),
  );
  save(
    manager.clients.find((c) => c.id === "cursor").file,
    JSON.stringify({ mcpServers: { [NAME]: legacy } }),
  );
  save(
    manager.clients.find((c) => c.id === "dsh").file,
    require("yaml").stringify([
      {
        insert: [
          {
            id: NAME,
            name: "@deepseek-ai/dsh-mcp-client",
            config: { transport: "stdio", serverName: NAME, ...legacy },
          },
        ],
      },
    ]),
  );
  save(
    manager.clients.find((c) => c.id === "gemini").file,
    JSON.stringify({
      mcpServers: {
        [NAME]: { command: "/Other/Plasmic.app/Contents/MacOS/Plasmic", args: ["--mcp"] },
      },
    }),
  );
  const statuses = new Map(manager.status().map((item) => [item.id, item]));
  for (const id of ["claude", "antigravity", "cursor", "dsh"]) {
    assert.equal(statuses.get(id).enabled, true, `${id} legacy entry should be recognized`);
    assert.equal(statuses.get(id).error, "", `${id} legacy entry should not error`);
  }
  assert.equal(statuses.get("gemini").enabled, false);
  assert.match(statuses.get("gemini").error, /different configuration/);
});
