const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { isDeepStrictEqual } = require("node:util");
const jsonc = require("jsonc-parser");
const toml = require("smol-toml");
const YAML = require("yaml");
const DSH_PLUGIN = "@deepseek-ai/dsh-mcp-client";
const NAME = "plasmic-desktop";
const BEGIN = "# BEGIN Plasmic Desktop MCP";
const END = "# END Plasmic Desktop MCP";
const CLIENTS = [
  ["claude", "Claude Code CLI", ".claude.json"],
  ["codex", "Codex CLI", ".codex/config.toml"],
  ["gemini", "Gemini CLI", ".gemini/settings.json"],
  ["antigravity", "Antigravity 2.0", ".gemini/config/mcp_config.json"],
  ["opencode", "OpenCode CLI", ".config/opencode/opencode.json"],
  ["kiro", "Kiro CLI", ".kiro/settings/mcp.json"],
  [
    "claude-desktop",
    "Claude Desktop",
    "Library/Application Support/Claude/claude_desktop_config.json",
  ],
  ["dsh", "DeepSeek Harness", ".dsh/profiles/desktop/cordis.patch.yml"],
  ["cursor", "Cursor", ".cursor/mcp.json"],
  ["windsurf", "Windsurf", ".codeium/windsurf/mcp_config.json"],
  ["vscode", "VS Code", "Library/Application Support/Code/User/mcp.json"],
  ["qoder", "Qoder", ".qoder/settings.json"],
  ["qoder-cn", "Qoder CN", ".qoder-cn/settings.json"],
  ["qwen", "Qwen Code CLI", ".qwen/settings.json"],
  ["workbuddy", "WorkBuddy", ".workbuddy/mcp.json"],
  ["factory", "Factory Droid CLI", ".factory/mcp.json"],
  ["copilot", "GitHub Copilot CLI", ".copilot/mcp-config.json"],
  [
    "cline",
    "Cline",
    "Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json",
  ],
  ["cline-cli", "Cline CLI", ".cline/data/settings/cline_mcp_settings.json"],
  ["zed", "Zed", ".config/zed/settings.json"],
  ["goose", "Goose CLI", ".config/goose/config.yaml"],
];
function entryFor(id, launch) {
  if (id === "dsh") return { transport: "stdio", serverName: NAME, ...launch };
  if (id === "opencode") {
    return {
      type: "local",
      command: [launch.command, ...launch.args],
      enabled: true,
    };
  }
  if (
    id === "claude" ||
    id === "vscode" ||
    id === "workbuddy" ||
    id === "factory"
  ) {
    return { type: "stdio", ...launch };
  }
  if (id === "copilot") {
    return { type: "stdio", ...launch, tools: ["*"] };
  }
  if (id === "cline" || id === "cline-cli") {
    return { ...launch, disabled: false };
  }
  if (id === "goose") {
    return {
      name: "Plasmic Desktop",
      type: "stdio",
      cmd: launch.command,
      args: launch.args,
      enabled: true,
      timeout: 300,
    };
  }
  return launch;
}
function object(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + ".plasmic-tmp";
  const mode = fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : 0o600;
  try {
    fs.writeFileSync(temporary, text, { mode });
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) {
      fs.unlinkSync(temporary);
    }
  }
}
class McpIntegrations {
  constructor({
    userData,
    command,
    args,
    home = os.homedir(),
    env = process.env,
    platform = process.platform,
  }) {
    this.launch = { command, args };
    this.errors = {};
    this.file = path.join(userData, "mcp-integrations.json");
    this.preferences = fs.existsSync(this.file)
      ? JSON.parse(fs.readFileSync(this.file, "utf8"))
      : {};
    this.clients = CLIENTS.map(([id, label, relative]) => {
      let file = path.join(home, relative);
      if (id === "codex" && env.CODEX_HOME) {
        file = path.join(env.CODEX_HOME, "config.toml");
      }
      if (id === "dsh") {
        const root = env.DSH_HOME?.trim() || path.join(home, ".dsh");
        const expanded = root === "~" ? home : /^~[\\/]/.test(root) ? path.join(home, root.slice(2)) : root;
        file = path.resolve(expanded, "profiles/desktop/cordis.patch.yml");
      }
      if (id === "opencode") {
        file = path.join(
          env.XDG_CONFIG_HOME || path.join(home, ".config"),
          "opencode/opencode.json",
        );
        if (fs.existsSync(file + "c")) {
          file += "c";
        }
      }
      if (id === "claude-desktop" && platform === "win32") {
        file = path.join(
          env.APPDATA || path.join(home, "AppData/Roaming"),
          "Claude/claude_desktop_config.json",
        );
      }
      if (id === "vscode") {
        if (platform === "win32") {
          file = path.join(
            env.APPDATA || path.join(home, "AppData/Roaming"),
            "Code/User/mcp.json",
          );
        } else if (platform === "linux") {
          file = path.join(
            env.XDG_CONFIG_HOME || path.join(home, ".config"),
            "Code/User/mcp.json",
          );
        }
      }
      if (id === "copilot" && env.COPILOT_HOME?.trim()) {
        file = path.join(env.COPILOT_HOME.trim(), "mcp-config.json");
      }
      if (id === "cline") {
        if (platform === "win32") {
          file = path.join(
            env.APPDATA || path.join(home, "AppData/Roaming"),
            "Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json",
          );
        } else if (platform === "linux") {
          file = path.join(
            env.XDG_CONFIG_HOME || path.join(home, ".config"),
            "Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json",
          );
        }
      }
      if (id === "cline-cli" && env.CLINE_MCP_SETTINGS_PATH?.trim()) {
        file = path.resolve(env.CLINE_MCP_SETTINGS_PATH.trim());
      }
      if (id === "zed") {
        if (platform === "win32") {
          file = path.join(
            env.APPDATA || path.join(home, "AppData/Roaming"),
            "Zed/settings.json",
          );
        } else if (platform === "linux") {
          file = path.join(
            env.XDG_CONFIG_HOME || path.join(home, ".config"),
            "zed/settings.json",
          );
        }
      }
      if (id === "goose") {
        if (platform === "win32") {
          file = path.join(
            env.APPDATA || path.join(home, "AppData/Roaming"),
            "Block/goose/config/config.yaml",
          );
        } else if (env.XDG_CONFIG_HOME) {
          file = path.join(env.XDG_CONFIG_HOME, "goose/config.yaml");
        }
      }
      let detectPaths = [file, path.dirname(file)];
      if (id === "claude") {
        detectPaths = [file, path.join(home, ".claude")];
      } else if (id === "dsh") {
        detectPaths = [file, path.dirname(file), path.resolve(file, "../../..")];
      } else if (id === "cline") {
        detectPaths = [file, path.dirname(file), path.resolve(file, "../..")];
      } else if (id === "cline-cli" && !env.CLINE_MCP_SETTINGS_PATH?.trim()) {
        detectPaths = [file, path.dirname(file), path.resolve(file, "../../..")];
      }
      return {
        id,
        label,
        file,
        detectPaths,
        unsupported: id === "claude-desktop" && platform === "linux",
      };
    });
  }
  detect(client) {
    if (client.unsupported) {
      return false;
    }
    return client.detectPaths.some((candidate) => {
      try {
        return fs.existsSync(candidate);
      } catch {
        return false;
      }
    });
  }
  entry(id) {
    return entryFor(id, this.launch);
  }
  legacyLaunch() {
    if (this.launch.args.length) {
      return undefined;
    }
    const suffix = "/Contents/Resources/mcp/plasmic-mcp";
    const normalized = this.launch.command.replace(/\\/g, "/");
    if (!normalized.endsWith(suffix)) {
      return undefined;
    }
    const bundle = normalized.slice(0, -suffix.length);
    return {
      command: path.posix.join(bundle, "Contents/MacOS/Plasmic"),
      args: ["--mcp"],
    };
  }
  customConfig() {
    return JSON.stringify({ mcpServers: { [NAME]: this.launch } }, null, 2);
  }
  read(client) {
    const text = fs.existsSync(client.file)
      ? fs.readFileSync(client.file, "utf8")
      : "";
    let data;
    try {
      if (client.id === "dsh") {
        // DSH profiles are patch lists. Preserve !!js scalars without evaluating them.
        const document = YAML.parseDocument(text.trim() ? text : "[]\n", {
          customTags: [{ tag: "tag:yaml.org,2002:js", resolve: (value) => value }],
        });
        if (document.errors.length || !YAML.isSeq(document.contents)) throw new Error();
        const matches = [];
        const match = (node) => {
          if (YAML.isMap(node) && (node.get("id") === NAME || node.getIn(["config", "serverName"]) === NAME)) matches.push(node);
        };
        YAML.visit(document, { Map(_key, node) { match(node); }, Alias(_key, node) { match(node.resolve(document)); } });
        if (matches.length > 1) throw new Error();
        const node = matches[0];
        const insert = document.contents.items.map((row) => YAML.isMap(row) && row.get("insert", true))
          .find((items) => YAML.isSeq(items) && items.items.includes(node));
        const managed = node && insert && node.get("id") === NAME && node.get("name") === DSH_PLUGIN
          && node.items.every((item) => ["id", "name", "config"].includes(item.key.value));
        return { document, node, insert, existing: node ? managed ? node.get("config", true).toJSON() : node.toJSON() : undefined };
      }
      if (client.id === "goose") {
        const document = YAML.parseDocument(text.trim() ? text : "{}\n");
        if (document.errors.length || !YAML.isMap(document.contents)) {
          throw new Error();
        }
        const extensions = document.get("extensions", true);
        if (
          extensions !== undefined &&
          !YAML.isMap(extensions) &&
          !(YAML.isScalar(extensions) && extensions.value === null)
        ) {
          throw new Error();
        }
        const existing =
          YAML.isMap(extensions) && extensions.has(NAME)
            ? extensions.get(NAME, true).toJSON()
            : undefined;
        return { document, extensions, existing };
      }
      if (client.id === "codex") {
        data = toml.parse(text);
      } else {
        const errors = [];
        data = jsonc.parse(text.trim() ? text : "{}", errors, {
          allowTrailingComma: true,
        });
        if (errors.length) {
          throw new Error();
        }
      }
      const key =
        client.id === "codex"
          ? "mcp_servers"
          : client.id === "opencode"
            ? "mcp"
            : client.id === "vscode"
              ? "servers"
              : client.id === "zed"
                ? "context_servers"
                : "mcpServers";
      if (!object(data) || (data[key] !== undefined && !object(data[key]))) {
        throw new Error();
      }
      return { text, data, key, existing: data[key]?.[NAME] };
    } catch {
      throw new Error("Invalid configuration file format. Fix the file first.");
    }
  }
  owned(id, existing) {
    if (
      isDeepStrictEqual(existing, this.entry(id), true) ||
      (this.preferences[id]?.entry &&
        isDeepStrictEqual(existing, this.preferences[id].entry, true))
    ) {
      return true;
    }
    const legacy = this.legacyLaunch();
    if (!legacy) {
      return false;
    }
    // Older desktop versions and manual setups used `<App>/Contents/MacOS/Plasmic --mcp`
    // (sometimes omitting `type: "stdio"` for Claude Code / VS Code).
    return (
      isDeepStrictEqual(existing, entryFor(id, legacy), true) ||
      ((id === "claude" || id === "vscode") &&
        isDeepStrictEqual(existing, legacy, true))
    );
  }
  status() {
    return this.clients.map((client) => {
      let enabled = false,
        error = "";
      try {
        if (client.unsupported) {
          throw new Error("Claude Desktop is not supported on Linux.");
        }
        const { existing } = this.read(client);
        enabled = existing !== undefined && !!this.owned(client.id, existing);
        if (existing !== undefined && !enabled) {
          throw new Error(
            "A different configuration with the same name already exists. It was not overwritten.",
          );
        }
      } catch (e) {
        error = e.message;
      }
      return {
        id: client.id,
        label: client.label,
        path: client.file,
        detected: this.detect(client),
        enabled,
        selected: !!this.preferences[client.id]?.enabled,
        error: error || this.errors[client.id] || "",
      };
    });
  }
  set(id, enabled) {
    const client = this.clients.find((item) => item.id === id);
    if (!client || typeof enabled !== "boolean") {
      throw new Error("Invalid client settings.");
    }
    if (client.unsupported) {
      throw new Error("Claude Desktop is not supported on Linux.");
    }
    const read = this.read(client);
    const { text, data, key, existing } = read;
    if (existing !== undefined && !this.owned(id, existing)) {
      throw new Error(
        "A different configuration with the same name already exists. It was not overwritten.",
      );
    }
    let result;
    if (id === "dsh") {
      const { document, node, insert } = read;
      if (enabled) {
        if (node) node.set("config", document.createNode(this.entry(id)));
        else document.add(document.createNode({ insert: [{ id: NAME, name: DSH_PLUGIN, config: this.entry(id) }] }));
      } else if (node) {
        insert.items.splice(insert.items.indexOf(node), 1);
        if (!insert.items.length) {
          const index = document.contents.items.findIndex((row) => YAML.isMap(row) && row.get("insert", true) === insert);
          if (document.contents.items[index].items.length === 1) document.delete(index);
        }
      }
      result = document.toString();
    } else if (id === "goose") {
      const { document, extensions } = read;
      if (enabled) {
        if (!YAML.isMap(extensions)) {
          document.set("extensions", document.createNode({}));
        }
        document.setIn(
          ["extensions", NAME],
          document.createNode(this.entry(id)),
        );
      } else if (YAML.isMap(extensions) && extensions.has(NAME)) {
        document.deleteIn(["extensions", NAME]);
        const updated = document.get("extensions", true);
        if (YAML.isMap(updated) && !updated.items.length) {
          document.delete("extensions");
        }
      }
      result = document.toString();
    } else if (id === "codex") {
      // Only remove our delimited table. Keep all unrelated TOML text and comments.
      const start = text.indexOf(BEGIN),
        end = text.indexOf(END);
      let rest = text;
      if (start >= 0 || end >= 0) {
        if (
          start < 0 ||
          end < start ||
          text.indexOf(BEGIN, start + BEGIN.length) >= 0
        ) {
          throw new Error("Invalid Plasmic configuration block.");
        }
        rest =
          text.slice(0, start) +
          text.slice(end + END.length).replace(/^\r?\n/, "");
        const expected = structuredClone(data);
        if (expected[key]) {
          delete expected[key][NAME];
          if (!Object.keys(expected[key]).length) {
            delete expected[key];
          }
        }
        const remaining = toml.parse(rest);
        if (remaining[key] && !Object.keys(remaining[key]).length) {
          delete remaining[key];
        }
        if (!isDeepStrictEqual(remaining, expected, true)) {
          throw new Error(
            "The Plasmic configuration block contains other settings. It was not modified.",
          );
        }
      } else if (existing !== undefined) {
        throw new Error(
          "This Codex entry is managed manually. Remove the existing entry before enabling it.",
        );
      }
      result = enabled
        ? rest +
          (rest.endsWith("\n") || !rest ? "" : "\n") +
          BEGIN +
          "\n" +
          toml
            .stringify({ mcp_servers: { [NAME]: this.entry(id) } })
            .replace(/^\[mcp_servers\]\n/, "") +
          "\n" +
          END +
          "\n"
        : rest;
      toml.parse(result);
    } else {
      result = jsonc.applyEdits(
        text.trim() ? text : "{}",
        jsonc.modify(
          text.trim() ? text : "{}",
          [key, NAME],
          enabled ? this.entry(id) : undefined,
          { formattingOptions: { insertSpaces: true, tabSize: 2 } },
        ),
      );
    }
    if (enabled || existing !== undefined) {
      write(client.file, result);
    }
    this.preferences[id] = { enabled, entry: this.entry(id) };
    write(this.file, JSON.stringify(this.preferences, null, 2));
    delete this.errors[id];
    return this.status();
  }
  restore() {
    for (const client of this.clients) {
      if (this.preferences[client.id]?.enabled) {
        try {
          this.set(client.id, true);
        } catch (error) {
          this.errors[client.id] = error.message;
        }
      }
    }
  }
}
module.exports = { McpIntegrations, NAME };
