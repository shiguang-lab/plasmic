const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const flush = () => new Promise((resolve) => setImmediate(resolve));
async function fixture(t, initial) {
  const dom = new JSDOM(
    "<html><body><button id=workspace>Workspace</button></body></html>",
    { runScripts: "outside-only" },
  );
  t.after(() => dom.window.close());
  let status = { currentVersion: "0.0.23", ...initial };
  let listener, open;
  dom.window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  dom.window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new dom.window.Event("close"));
  };
  const commands = [];
  let closed = 0;
  dom.window.desktopUpdates = {
    closed: () => { closed++; },
    onOpen: (callback) => {
      open = callback;
    },
    onStatus: (callback) => {
      listener = callback;
    },
    command: async (command) => {
      commands.push(command);
      return status;
    },
  };
  dom.window.eval(
    fs.readFileSync(path.join(__dirname, "../src/renderer-i18n.js"), "utf8"),
  );
  dom.window.eval(
    fs.readFileSync(path.join(__dirname, "../src/update-dialog.js"), "utf8"),
  );
  await flush();
  const root = dom.window.document.getElementById(
    "plasmic-desktop-update-dialog",
  ).shadowRoot;
  return {
    window: dom.window,
    commands,
    get closed() { return closed; },
    dialog: root.querySelector("dialog"),
    open: () => open(status),
    element: (id) => root.getElementById(id),
    send: (next) => {
      status = { currentVersion: "0.0.23", ...next };
      listener(status);
    },
  };
}

test("current release notes show the dialog's What's new heading once", async (t) => {
  const { version } = require("../package.json");
  const releaseNotes = fs.readFileSync(
    path.join(__dirname, `../release-notes/${version}.md`),
    "utf8",
  );
  const ui = await fixture(t, { phase: "available", version, releaseNotes });
  const headings = ui.element("notes-section").querySelectorAll("h2, h3");
  assert.equal(
    [...headings].filter(
      (heading) => heading.textContent.toLowerCase() === "what's new",
    ).length,
    1,
  );
  assert.equal(ui.element("notes-section").hidden, false);
  assert.ok(ui.element("notes").querySelectorAll("li").length > 0);
});

test("update UI follows download and install events without installing automatically", async (t) => {
  const ui = await fixture(t, {
    phase: "available",
    version: "0.0.24",
    releaseNotes:
      "## Improvements\n- Faster navigation\n- <img src=x onerror=alert(1)>",
  });
  assert.equal(ui.element("current-version").textContent, "0.0.23");
  assert.equal(ui.element("latest-version").textContent, "0.0.24");
  assert.equal(ui.element("notes").querySelectorAll("li").length, 2);
  assert.equal(ui.element("notes").querySelector("img"), null);
  assert.match(ui.element("notes").textContent, /<img/);
  assert.equal(
    ui.element("primary").disabled,
    true,
    "Downloads start in the manager without another click",
  );
  assert.deepEqual(ui.commands, ["status"]);
  ui.send({ phase: "downloading", version: "0.0.24", percent: 45.8 });
  assert.equal(ui.element("download").hidden, false);
  assert.equal(ui.element("progress").value, 45);
  assert.equal(ui.element("primary").disabled, true);
  ui.send({ phase: "downloading", percent: 140 });
  assert.equal(ui.element("progress").value, 100);
  ui.send({ phase: "downloaded", version: "0.0.24" });
  assert.equal(ui.dialog.open, false, "Status events must not open the dialog");
  ui.open();
  assert.equal(ui.dialog.open, true);
  assert.equal(ui.element("primary").textContent, "Restart and Install");
  assert.equal(ui.commands.includes("install"), false);
  ui.element("primary").click();
  await flush();
  assert.equal(ui.commands.at(-1), "install");
  ui.send({ phase: "installing" });
  const cancel = new ui.window.Event("cancel", { cancelable: true });
  ui.dialog.dispatchEvent(cancel);
  assert.equal(cancel.defaultPrevented, true);
  assert.equal(ui.commands.at(-1), "install");
});

test("Later closes only the dialog", async (t) => {
  const ui = await fixture(t, {
    phase: "available",
    version: "0.0.24",
    releaseNotes: [{ note: "- Improvement" }],
  });
  assert.equal(ui.element("notes-section").hidden, false);
  ui.open();
  assert.equal(ui.dialog.open, true);
  ui.element("secondary").click();
  await flush();
  assert.equal(ui.dialog.open, false);
  assert.equal(ui.commands.includes("close"), false);
  assert.equal(ui.closed, 1);
  assert.equal(ui.commands.includes("install"), false);
});

test("a rejected update command clears stale release details without displaying an exception", async (t) => {
  const ui = await fixture(t, {
    phase: "downloaded",
    version: "0.0.24",
    releaseNotes: "- Improvement",
  });
  ui.window.desktopUpdates.command = async () => {
    throw new Error("net::ERR_CONNECTION_REFUSED");
  };
  ui.open();
  ui.element("primary").click();
  await flush();
  assert.equal(ui.element("status").textContent, "Update could not be completed");
  assert.equal(
    ui.element("description").textContent,
    "Try again when your connection and design are ready.",
  );
  assert.equal(ui.element("primary").textContent, "Retry");
  assert.equal(ui.element("current-version").textContent, "0.0.23");
  assert.equal(ui.element("latest").hidden, true);
  assert.equal(ui.element("notes-section").hidden, true);
  assert.doesNotMatch(
    ui.dialog.textContent,
    /ERR_CONNECTION_REFUSED/,
  );
});

test("install errors keep the ready version visible and allow retrying or restarting without saving", async (t) => {
  const ui = await fixture(t, {
    phase: "error",
    version: "1.0.8",
    releaseNotes: "- Fix canvas",
    errorMessage: {
      key: "Try again when your connection and design are ready.",
      values: {},
    },
  });
  ui.open();
  assert.equal(ui.element("current-version").textContent, "0.0.23");
  assert.equal(ui.element("latest").hidden, false);
  assert.equal(ui.element("latest-version").textContent, "1.0.8");
  assert.equal(
    ui.element("description").textContent,
    "Try again when your connection and design are ready.",
  );
  assert.equal(ui.element("primary").textContent, "Restart and Install");
  assert.equal(ui.element("force").hidden, false);
  assert.equal(ui.element("force").textContent, "Restart without saving");
  ui.element("primary").click();
  await flush();
  assert.equal(ui.commands.at(-1), "install");
  ui.element("force").click();
  await flush();
  assert.equal(ui.commands.at(-1), "install-force");
  ui.send({ phase: "downloaded", version: "1.0.8" });
  assert.equal(ui.element("force").hidden, true);
});

test("a completed check removes stale release information and provides Done", async (t) => {
  const ui = await fixture(t, { phase: "checking" });
  assert.equal(ui.element("primary").disabled, true);
  ui.send({
    phase: "available",
    version: "0.0.24",
    releaseNotes: "- Improvement",
  });
  ui.send({ phase: "current" });
  assert.equal(ui.element("latest").hidden, true);
  assert.equal(ui.element("notes-section").hidden, true);
  assert.equal(ui.element("primary").textContent, "Done");
  ui.element("primary").click();
  await flush();
  assert.equal(ui.dialog.open, false);
  assert.equal(ui.commands.includes("close"), false);
  assert.equal(ui.closed, 1);
});

test("update dialog stays isolated and follows Studio appearance", async (t) => {
  const ui = await fixture(t, { phase: "downloaded", version: "0.0.31" });
  assert.equal(ui.dialog.open, false);
  ui.open();
  assert.equal(ui.dialog.open, true);
  assert.equal(ui.dialog.getAttribute("aria-label"), "Software Update");
  assert.equal(ui.element("dismiss").disabled, false);
  ui.element("dismiss").click();
  assert.equal(ui.dialog.open, false);
  assert.equal(ui.commands.includes("install"), false);
  const style = ui.dialog.getRootNode().querySelector("style").textContent;
  assert.match(style, /color-scheme: light;/);
  const host = ui.window.document.getElementById(
    "plasmic-desktop-update-dialog",
  );
  assert.equal(host.dataset.uiAppearance, "light");
  ui.window.document.documentElement.dataset.uiAppearance = "dark";
  await flush();
  assert.equal(host.dataset.uiAppearance, "dark");
  assert.match(style, /:host\(\[data-ui-appearance="dark"\]\) dialog/);
  ui.window.document.documentElement.dataset.uiAppearance = "light";
  await flush();
  assert.equal(host.dataset.uiAppearance, "light");
  assert.doesNotMatch(style, /prefers-color-scheme/);
  assert.equal(ui.window.document.querySelector("style"), null);
  ui.open();
  ui.send({ phase: "installing" });
  assert.equal(ui.element("dismiss").disabled, true);
});


test("dialog keyboard events stay inside the modal without cancelling native defaults", async (t) => {
  const ui = await fixture(t, { phase: "current" });
  ui.open();
  let forwarded = 0;
  for (const type of ["keydown", "keypress", "keyup"]) {
    ui.window.document.body.addEventListener(type, event => {
      forwarded++;
      event.preventDefault();
    });
    const event = new ui.window.KeyboardEvent(type, {
      key: "Escape", bubbles: true, composed: true, cancelable: true,
    });
    ui.dialog.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false, "Native dialog cancellation must remain available");
  }
  assert.equal(forwarded, 0, "Global Studio shortcuts must not receive modal keys");
});
