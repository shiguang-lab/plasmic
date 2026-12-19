const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

function setupToastDom() {
  const source = fs.readFileSync(
    path.resolve(__dirname, "../src/update-ui.js"),
    "utf8",
  );
  const dom = new JSDOM("<!doctype html><html><head></head><body><div data-desktop-update-slot='header'></div></body></html>", {
    url: "https://studio.example/dashboard",
    runScripts: "outside-only",
  });
  const { window } = dom;
  let onStatusCallback;
  const commands = [];
  window.HTMLElement.prototype.checkVisibility = () => true;
  window.HTMLElement.prototype.showPopover = () => {};
  window.HTMLElement.prototype.hidePopover = () => {};
  window.desktopUiI18n = {
    t: (key, values = {}) =>
      key.replace(/\{(\w+)\}/g, (_, k) => (values[k] === undefined ? `{${k}}` : String(values[k]))),
    snapshot: () => ({ locale: "en", messages: {} }),
    setSnapshot: () => {},
    subscribe: () => () => {},
  };
  window.desktopUpdates = {
    command: async (cmd) => {
      commands.push(cmd);
      return { phase: "idle", currentVersion: "0.10.14" };
    },
    onStatus: (cb) => {
      onStatusCallback = cb;
    },
  };
  window.eval(source);
  return { window, commands, onStatus: (s) => onStatusCallback(s) };
}

test("update-ui toast supports Update on next restart and Restart and Install", () => {
  const { window, commands, onStatus } = setupToastDom();
  const toast = window.document.getElementById("plasmic-desktop-update-toast");
  const headerControl = window.document.getElementById("plasmic-desktop-update");
  assert.equal(toast.hidden, true);

  onStatus({ phase: "downloading", version: "0.10.15", percent: 42 });
  assert.equal(toast.hidden, false);
  assert.equal(headerControl.hidden, false);
  assert.equal(toast.querySelector(".toast-secondary").textContent, "Auto-restart when ready");
  assert.equal(toast.querySelector(".toast-action").textContent, "Details");

  toast.querySelector(".toast-action").click();
  assert.deepEqual(commands.slice(-1), ["open"]);

  onStatus({ phase: "downloaded", version: "0.10.15", percent: 100 });
  assert.equal(toast.hidden, false);
  assert.equal(toast.querySelector(".toast-secondary").textContent, "Update on next restart");
  assert.equal(toast.querySelector(".toast-action").textContent, "Restart and Install");

  // Clicking "Update on next restart" dismisses the toast while keeping header icon visible.
  toast.querySelector(".toast-secondary").click();
  assert.equal(toast.hidden, true);
  assert.equal(headerControl.hidden, false);

  const styleText = [...window.document.head.querySelectorAll("style")].map((s) => s.textContent).join("\n");
  assert.match(styleText, /#plasmic-desktop-update-toast\s*\{[^}]*max-height:\s*60px/);
  assert.match(styleText, /white-space:\s*nowrap/);
});

test("update-ui toast auto-restarts when Auto-restart when ready is armed", () => {
  const { window, commands, onStatus } = setupToastDom();
  const toast = window.document.getElementById("plasmic-desktop-update-toast");

  onStatus({ phase: "downloading", version: "0.10.16", percent: 50 });
  const secondary = toast.querySelector(".toast-secondary");
  assert.equal(secondary.getAttribute("aria-pressed"), "false");
  secondary.click();
  assert.equal(secondary.getAttribute("aria-pressed"), "true");
  assert.equal(secondary.textContent, "Auto-restart on");

  onStatus({ phase: "downloaded", version: "0.10.16", percent: 100 });
  assert.deepEqual(commands.slice(-1), ["install"]);
});
