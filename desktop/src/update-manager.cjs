const { EventEmitter } = require("node:events");

const { beta } = require("./release-version.cjs");
const semver = require("semver");

class UpdateManager extends EventEmitter {
  constructor({ updater, version, enabled, beforeInstall, canInstallBeta }) {
    super();
    this.updater = updater;
    this.enabled = enabled;
    this.canInstallBeta = canInstallBeta;
    this.beforeInstall = beforeInstall;
    this.skipQuitProtection = false;
    this.state = {
      phase: enabled ? "idle" : "disabled",
      currentVersion: version,
    };
    // This manager starts downloads on every platform, including the custom macOS updater.
    updater.autoDownload = false;
    updater.allowDowngrade = false;
    updater.allowPrerelease = false;
    updater.on("checking-for-update", () => {
      if (!this.ready) this.set({ phase: "checking" });
    });
    updater.on("update-available", (info) => {
      this.discardSupersededBeta(info);
      if (this.installQueued || (this.ready && !semver.gt(info.version, this.ready.version))) return;
      this.set({
        phase: "available",
        version: info.version,
        releaseNotes: info.localizedReleaseNotes || info.releaseNotes,
        percent: undefined,
        errorMessage: undefined,
      });
    });
    updater.on("update-not-available", (info) => {
      this.discardSupersededBeta(info);
      if (!this.ready) this.set({ phase: "current", version: undefined, releaseNotes: undefined, errorMessage: undefined });
    });
    updater.on("download-progress", (progress) =>
      this.set({ phase: "downloading", percent: Math.floor(progress.percent), errorMessage: undefined }),
    );
    updater.on("update-downloaded", (info) => {
      updater.autoInstallOnAppQuit = !beta.test(info.version);
      this.ready = {
        phase: "downloaded", version: info.version, percent: 100,
        releaseNotes: info.localizedReleaseNotes || info.releaseNotes || this.state.releaseNotes,
        errorMessage: undefined,
      };
      this.set(this.ready);
    });
    updater.on("error", (error) => this.fail(error));
  }
  discardSupersededBeta(info) {
    if (this.ready && beta.test(this.ready.version) && this.ready.version !== info?.version) {
      this.ready = undefined;
      this.updater.autoInstallOnAppQuit = false;
    }
  }
  async verifyBetaInstall(version) {
    if (beta.test(version) && !(await this.canInstallBeta?.(version))) {
      this.ready = undefined;
      this.updater.autoInstallOnAppQuit = false;
      throw new Error("Beta update is no longer available for this account");
    }
  }
  set(value) {
    if (!this.enabled || this.quitPreparation) return;
    this.state = { ...this.state, ...value };
    this.emit("status", this.state);
  }
  fail(error) {
    if (!this.enabled || this.quitPreparation) return;
    console.warn("Desktop update failed:", error.message);
    this.skipQuitProtection = false;
    const errorMessage = error?.uiMessage?.key ? error.uiMessage : undefined;
    if (this.state.phase === "installing") {
      // Preserve the verified ready release so the UI keeps showing the latest
      // version and allows retrying the restart instead of resetting to empty.
      this.set(this.ready ? {
        ...this.ready,
        phase: "error",
        errorMessage,
      } : {
        phase: "error",
        version: undefined,
        releaseNotes: undefined,
        percent: undefined,
        errorMessage,
      });
      return;
    }
    if (this.state.phase === "error" && this.ready) return;
    this.set(this.ready ? { ...this.ready, errorMessage: undefined } : {
      phase: "error",
      version: undefined,
      releaseNotes: undefined,
      percent: undefined,
      errorMessage: undefined,
    });
  }
  cancelInstall() {
    if (!this.enabled || this.quitPreparation) return;
    this.skipQuitProtection = false;
    if (this.state.phase !== "installing") return;
    if (this.ready) {
      this.set({ ...this.ready, phase: "downloaded", errorMessage: undefined });
    } else {
      this.set({ phase: "error", version: undefined, releaseNotes: undefined, percent: undefined, errorMessage: undefined });
    }
  }
  prepareQuit() {
    if (!this.updater.prepareInstallOnQuit) return;
    if (this.state.phase === "installing") return this.quitPreparation || this.running;
    if (!this.ready) return;
    // A normal quit installs the last verified Mac archive even if a newer
    // download is offline or still in progress.
    this.set({ ...this.ready, phase: "installing" });
    const version = this.ready.version;
    const prepare = beta.test(version)
      ? this.verifyBetaInstall(version).then(() => this.updater.prepareInstallOnQuit(version))
      : this.updater.prepareInstallOnQuit(version);
    this.quitPreparation = prepare.catch(error => {
      this.quitPreparation = undefined;
      this.fail(error);
    });
    return this.quitPreparation;
  }
  async command(command) {
    if (command === "status") return this.state;
    if (!this.enabled) return this.state;
    if (!["check", "download", "install", "install-force"].includes(command))
      throw new Error("Invalid update command");
    const isInstall = command === "install" || command === "install-force";
    const force = command === "install-force";
    if (this.running) {
      const canQueueInstall =
        isInstall &&
        (this.state.phase === "downloaded" ||
          (this.state.phase === "error" && !!this.ready));
      if (!canQueueInstall) return this.running;
      this.installQueued = true;
      await this.running;
      this.installQueued = false;
      if (this.running) return this.running;
    }
    if (this.state.phase === "installing")
      return this.state;
    const canInstall =
      this.state.phase === "downloaded" ||
      (this.state.phase === "error" && !!this.ready);
    if (
      command !== "check" &&
      (command === "download"
        ? this.state.phase !== "available"
        : !canInstall)
    )
      return this.state;
    this.running = (async () => {
      try {
        if (command === "check") await this.updater.checkForUpdates();
        if (
          command === "download" ||
          (command === "check" && this.state.phase === "available")
        ) {
          this.set({ phase: "downloading", percent: 0, errorMessage: undefined });
          await this.updater.downloadUpdate();
        }
        if (isInstall) {
          this.skipQuitProtection = force;
          this.set({ phase: "installing", errorMessage: undefined });
          if (!force) {
            const prep = await this.beforeInstall();
            if (prep?.skippedSave) this.skipQuitProtection = true;
          }
          await this.verifyBetaInstall(this.state.version);
          await this.updater.quitAndInstall(false, true);
        }
      } catch (error) {
        this.fail(error);
      }
      return this.state;
    })();
    try {
      return await this.running;
    } finally {
      this.running = undefined;
    }
  }
  start() {
    if (this.state.phase === "disabled") return;
    void this.command("check");
    this.interval = setInterval(
      () => {
        if (["idle", "current", "available", "error", "downloaded"].includes(this.state.phase))
          void this.command("check");
      },
      60 * 1000,
    );
    this.interval.unref();
  }
  stop() {
    clearInterval(this.interval);
  }
}
module.exports = { UpdateManager };
