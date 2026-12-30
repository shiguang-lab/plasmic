const { t, subscribe } = window.desktopUiI18n;
const KNOWN_ERRORS = new Set([
  "Invalid configuration file format. Fix the file first.",
  "A different configuration with the same name already exists. It was not overwritten.",
  "Claude Desktop is not supported on Linux.",
  "This Codex entry is managed manually. Remove the existing entry before enabling it.",
  "The Plasmic configuration block contains other settings. It was not modified.",
  "Invalid Plasmic configuration block.",
]);
const dialog = document.querySelector(".dialog");
if (dialog) {
  let active = true;
  const disarm = () => {
    active = false;
    document.removeEventListener("pointerdown", disarm, true);
    document.removeEventListener("keydown", disarm, true);
    document.removeEventListener("focusin", onInitialFocus, true);
  };
  const onInitialFocus = (event) => {
    if (!active) return;
    disarm();
    // macOS modal activation focuses the first button; keep controls unfocused on open.
    if (event.target === document.getElementById("close")) {
      dialog.focus();
    }
  };
  // `ready-to-show` can show and focus #close before this script runs.
  if (document.activeElement === document.getElementById("close")) {
    dialog.focus();
  } else {
    document.addEventListener("pointerdown", disarm, true);
    document.addEventListener("keydown", disarm, true);
    document.addEventListener("focusin", onInitialFocus, true);
  }
}
const scrollHost = document.getElementById("settings-scroll");
if (scrollHost) {
  window.referenceBrowserUi?.mountScrollArea(scrollHost, false);
}
let latestItems = [];
let loadState = "loading";
let noticeKey = "";
let noticeFailed = false;
function setLoadState(state) {
  loadState = state;
  if (scrollHost) {
    scrollHost.dataset.loadState = state;
  }
}
const clients = document.getElementById("clients");
const notice = document.getElementById("notice");
function renderRow(item, items) {
  const row = document.createElement("div");
  row.className = "client";
  const text = document.createElement("div");
  const name = document.createElement("div");
  name.className = "name";
  name.textContent = item.label;
  const detail = document.createElement("div");
  detail.className = "detail" + (item.error ? " error" : "");
  if (item.error) console.error("MCP configuration unavailable", item.error);
  detail.textContent = t(
    item.error
      ? KNOWN_ERRORS.has(item.error)
        ? item.error
        : "MCP configuration unavailable."
      : (item.enabled
        ? "Configured"
        : item.selected
          ? "Configuration missing. Enable again to restore it."
          : item.detected
            ? "Detected, not configured"
            : "Not configured"),
  );
  text.title = item.path;
  text.append(name, detail);
  const toggle = document.createElement("button");
  toggle.className = "switch";
  toggle.dataset.clientId = item.id;
  toggle.type = "button";
  toggle.setAttribute("role", "switch");
  toggle.setAttribute("aria-label", item.label);
  toggle.setAttribute("aria-checked", String(item.enabled));
  toggle.addEventListener("click", async () => {
    for (const button of clients.querySelectorAll("button")) {
      button.disabled = true;
    }
    showNotice("");
    try {
      const result = await window.mcpSettings.set(item.id, !item.enabled);
      render(
        result.clients.map((client) =>
          result.error && client.id === item.id
            ? { ...client, error: result.error }
            : client,
        ),
      );
      showNotice(
        result.error ? "Could not update MCP configuration." :
          "Configuration updated. Restart the client or refresh its MCP configuration.",
        !!result.error,
      );
    } catch (error) {
      console.error("MCP configuration update failed", error);
      showNotice(
        "Could not update MCP configuration.",
        true,
      );
      render(items);
    }
  });
  row.append(text, toggle);
  return row;
}
function renderGroup(labelKey, groupItems, allItems, showHeader) {
  const section = document.createElement("section");
  section.className = "client-group";
  if (showHeader) {
    const header = document.createElement("div");
    header.className = "group-header";
    const heading = document.createElement("h3");
    heading.className = "group-title";
    heading.textContent = t(labelKey);
    const count = document.createElement("span");
    count.className = "group-count";
    count.textContent = String(groupItems.length);
    header.append(heading, count);
    section.append(header);
  }
  const list = document.createElement("div");
  list.className = "group-list";
  for (const item of groupItems) {
    list.append(renderRow(item, allItems));
  }
  section.append(list);
  return section;
}
function render(items) {
  setLoadState("ready");
  clients.setAttribute("aria-busy", "false");
  latestItems = items;
  clients.replaceChildren();
  const isHighlighted = (item) =>
    !!(item.detected || item.enabled || item.selected || item.error);
  const primary = items.filter(isHighlighted);
  const other = items.filter((item) => !isHighlighted(item));
  const showGroups = primary.length > 0 && other.length > 0;
  if (primary.length > 0) {
    clients.append(renderGroup("Detected", primary, items, showGroups));
  }
  if (other.length > 0) {
    clients.append(renderGroup("Other clients", other, items, showGroups));
  }
}
document.getElementById("close").onclick = () => window.mcpSettings.close();
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    window.mcpSettings.close();
  }
});
document.getElementById("copy").onclick = async () => {
  try {
    await window.mcpSettings.copy();
    showNotice("MCP configuration copied.");
  } catch {
    showNotice("Copy failed. Please try again.", true);
  }
};
const copyPromptButton = document.getElementById("copy-prompt");
if (copyPromptButton) {
  copyPromptButton.onclick = async () => {
    try {
      await window.mcpSettings.copyPrompt();
      showNotice("Test prompt copied.");
    } catch {
      showNotice("Copy failed. Please try again.", true);
    }
  };
}
function showNotice(key, failed = false) {
  noticeKey = key;
  noticeFailed = failed;
  notice.textContent = t(key);
  notice.classList.toggle("error", failed);
  notice.setAttribute("role", failed ? "alert" : "status");
}
function createSkeletonGroup(nameWidths) {
  const section = document.createElement("section");
  section.className = "client-group skeleton-group";
  section.setAttribute("aria-hidden", "true");
  const header = document.createElement("div");
  header.className = "group-header";
  const title = document.createElement("span");
  title.className = "skeleton-bar skeleton-title";
  const count = document.createElement("span");
  count.className = "skeleton-bar skeleton-count";
  header.append(title, count);
  const list = document.createElement("div");
  list.className = "group-list";
  for (const width of nameWidths) {
    const row = document.createElement("div");
    row.className = "client";
    const text = document.createElement("div");
    text.className = "skeleton-text";
    const name = document.createElement("span");
    name.className = "skeleton-bar skeleton-name";
    name.style.width = `${width}px`;
    const detail = document.createElement("span");
    detail.className = "skeleton-bar skeleton-detail";
    text.append(name, detail);
    const toggle = document.createElement("span");
    toggle.className = "skeleton-bar skeleton-switch";
    row.append(text, toggle);
    list.append(row);
  }
  section.append(header, list);
  return section;
}
function renderLoadState() {
  clients.replaceChildren();
  clients.setAttribute("aria-busy", String(loadState === "loading"));
  const message = document.createElement("p");
  message.setAttribute("role", loadState === "failed" ? "alert" : "status");
  message.textContent = t(
    loadState === "failed"
      ? "Unable to read the MCP configuration."
      : "Loading configuration…",
  );
  if (loadState === "failed") {
    message.className = "error";
    const retry = document.createElement("button");
    retry.className = "copy";
    retry.type = "button";
    retry.textContent = t("Retry");
    retry.onclick = load;
    clients.append(message, retry);
  } else {
    message.className = "sr-only";
    clients.append(
      message,
      createSkeletonGroup([128, 96, 116, 134]),
      createSkeletonGroup([88, 108]),
    );
  }
}
async function load() {
  setLoadState("loading");
  renderLoadState();
  try {
    render((await window.mcpSettings.get()).clients);
  } catch {
    setLoadState("failed");
    renderLoadState();
  }
}
void load();
subscribe(() => {
  if (loadState === "ready") {
    render(latestItems);
  } else {
    renderLoadState();
  }
  showNotice(noticeKey, noticeFailed);
});
