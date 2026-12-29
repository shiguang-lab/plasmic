const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

function setupToastDom(messages = {}, locale = "en") {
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
      (Object.hasOwn(messages, key) ? messages[key] : key).replace(
        /\{(\w+)\}/g,
        (_, k) => (values[k] === undefined ? `{${k}}` : String(values[k])),
      ),
    snapshot: () => ({ locale, messages }),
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

  const toastBody = toast.querySelector(".toast-body");
  const toastProgress = toast.querySelector(".toast-progress");
  const toastActions = toast.querySelector(".toast-actions");
  assert.ok(toastBody && toastProgress && toastActions);
  assert.equal(toastBody.nextElementSibling, toastProgress);
  assert.equal(toastProgress.nextElementSibling, toastActions);
  assert.equal(toastProgress.hidden, true);
  assert.ok(toastBody.querySelector(".toast-text"));
  assert.ok(toastActions.querySelector(".toast-secondary"));
  assert.ok(toastActions.querySelector(".toast-action"));

  const styleText = [...window.document.head.querySelectorAll("style")].map((s) => s.textContent).join("\n");
  assert.match(styleText, /#plasmic-desktop-update-toast\s*\{[^}]*flex-direction:\s*column/);
  assert.doesNotMatch(styleText, /#plasmic-desktop-update-toast\s*\{[^}]*max-height:\s*60px/);
  assert.match(styleText, /\.toast-text\s*\{[^}]*white-space:\s*normal/);
  assert.match(styleText, /\.toast-actions\s*\{[^}]*justify-content:\s*flex-end/);
});

test("update-ui toast shows progress bar while downloading", () => {
  const { window, onStatus } = setupToastDom();
  const toast = window.document.getElementById("plasmic-desktop-update-toast");
  const progress = toast.querySelector(".toast-progress");
  const bar = toast.querySelector(".toast-progress-bar");
  onStatus({ phase: "downloading", version: "0.10.16", percent: 42 });
  assert.equal(progress.hidden, false);
  assert.equal(bar.style.width, "42%");
  onStatus({ phase: "downloaded", version: "0.10.16", percent: 100 });
  assert.equal(progress.hidden, true);
});

test("update-ui toast hides action row while installing", () => {
  const { window, onStatus } = setupToastDom();
  const toast = window.document.getElementById("plasmic-desktop-update-toast");
  onStatus({ phase: "installing", version: "0.10.16" });
  assert.equal(toast.hidden, false);
  assert.equal(toast.querySelector(".toast-actions").hidden, true);
  assert.equal(toast.querySelector(".toast-dismiss").hidden, true);
});

test("update-ui toast localizes all action labels with zh-CN messages", () => {
  const zhCN = JSON.parse(
    fs.readFileSync(
      path.resolve(__dirname, "../../platform/wab/src/wab/client/i18n/locales/zh-CN.json"),
      "utf8",
    ),
  );
  const { window, onStatus } = setupToastDom(zhCN, "zh-CN");
  const toast = window.document.getElementById("plasmic-desktop-update-toast");

  onStatus({ phase: "downloading", version: "0.10.16", percent: 50 });
  const secondary = toast.querySelector(".toast-secondary");
  assert.equal(secondary.textContent, "就绪后自动重启");
  assert.equal(toast.querySelector(".toast-action").textContent, "详情");
  secondary.click();
  assert.equal(secondary.textContent, "已开启自动重启");

  const downloadedDom = setupToastDom(zhCN, "zh-CN");
  downloadedDom.onStatus({ phase: "downloaded", version: "0.10.16", percent: 100 });
  const readyToast = downloadedDom.window.document.getElementById("plasmic-desktop-update-toast");
  assert.equal(
    readyToast.querySelector(".toast-text").textContent,
    "更新 0.10.16 已就绪，重启 Plasmic 即可安装。",
  );
  assert.equal(readyToast.querySelector(".toast-secondary").textContent, "下次重启时更新");
  assert.equal(readyToast.querySelector(".toast-action").textContent, "重启并安装");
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

test("update-ui toast stays visible on install error with ready version and allows restarting without saving", () => {
  const { window, commands, onStatus } = setupToastDom();
  const toast = window.document.getElementById("plasmic-desktop-update-toast");
  const headerControl = window.document.getElementById("plasmic-desktop-update");
  onStatus({
    phase: "error",
    version: "1.0.8",
    errorMessage: {
      key: "Try again when your connection and design are ready.",
      values: {},
    },
  });
  assert.equal(toast.hidden, false);
  assert.equal(headerControl.hidden, false);
  assert.equal(
    toast.querySelector(".toast-text").textContent,
    "Try again when your connection and design are ready.",
  );
  assert.equal(toast.querySelector(".toast-secondary").textContent, "Details");
  assert.equal(toast.querySelector(".toast-action").textContent, "Restart without saving");
  toast.querySelector(".toast-secondary").click();
  assert.deepEqual(commands.slice(-1), ["open"]);
  toast.querySelector(".toast-action").click();
  assert.deepEqual(commands.slice(-1), ["install-force"]);
});
