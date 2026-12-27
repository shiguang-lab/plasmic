import {
  dispatchFrameInteraction,
  trackFrameInteractions,
} from "@/wab/client/frame-ctx/frame-interactions";
import { getUiLocale } from "@/wab/client/i18n";
import { translate } from "@/wab/client/i18n/locales";
/// <reference types="@types/resize-observer-browser" />
import { handleError, normalizeError } from "@/wab/client/ErrorNotifications";
import { isCanvasOverlay } from "@/wab/client/components/canvas/CanvasFrame";
import { pickCanvasTargetFromStack } from "@/wab/client/components/canvas/canvas-hit-test";
import { CanvasFrameInfoOwner } from "@/wab/client/components/canvas/canvas-frame-info";
import { observeFullHeightExpansion } from "@/wab/client/components/canvas/canvas-full-height";
import { CanvasRegistrations } from "@/wab/client/components/canvas/canvas-registrations";
import { CanvasHostlessInputs } from "@/wab/client/components/canvas/canvas-hostless-inputs";
import { SubDeps } from "@/wab/client/components/canvas/subdeps";
import {
  ensureCanvasBaseRuntime,
  ensureCanvasRuntime,
  execHostLessPackageTarget,
  HostLessPackageRequest,
  getReactWebBundle,
  getReactWebBundleUrl,
  loadHostLessPackageTargets,
  getVersionForCanvasPackages,
} from "@/wab/client/components/studio/studio-bundles";
import * as domMod from "@/wab/client/dom";
import { NodeAndOffset } from "@/wab/client/dom";
import { upsertJQSelector } from "@/wab/client/dom-utils";
import { scriptExecAsync, scriptExecUrl, yieldToMain } from "@/wab/client/script-exec";
import { ENV } from "@/wab/client/env";
import { PlasmicWindowInternals } from "@/wab/client/frame-ctx/windows";
import { isBuiltinStudioDocument } from "@/wab/client/frame-ctx/host-window";
import { globalHookCtx } from "@/wab/client/react-global-hook/globalHook";
import { FrameState } from "@/wab/client/react-global-hook/types";
import { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import { ViewCtx } from "@/wab/client/studio-ctx/view-ctx";
import {
  getFrameAuthoredHeight,
  getFrameAuthoredWidth,
  getFrameHeight,
  getFrameHeightMode,
  getFrameWidth,
  getFrameWidthMode,
  isHeightAutoDerived,
  isHeightHug,
  isWidthAutoDerived,
  isWidthHug,
  measuredFrameHeight,
  measuredFrameWidth,
  setFrameAuthoredHeight,
  setFrameAuthoredWidth,
  updateAutoDerivedFrameHeight,
  updateAutoDerivedFrameWidth,
} from "@/wab/shared/Arenas";
import { getBuiltinComponentRegistrations } from "@/wab/shared/code-components/builtin-code-components";
import { CodeComponentsRegistry } from "@/wab/shared/code-components/code-components";
import {
  ensure,
  assert,
  ensureInstance,
  spawn,
  withTimeout,
} from "@/wab/shared/common";
import { Box } from "@/wab/shared/geom";
import { disposeCanvasFactories } from "@/wab/client/components/canvas/canvas-factories";
import { ArenaFrame } from "@/wab/shared/model/classes";
import { CodeLibraryRegistration } from "@/wab/shared/register-library";
import { getStaticBaseUrl } from "@/wab/shared/urls";
import {
  ComponentRegistration,
  CustomFunctionRegistration,
} from "@plasmicapp/host";
import { notification } from "antd";
import $ from "jquery";
import L from "lodash";
import React from "react";

let gCanvasCtxIndex = 0;

/**
 * Timeout for waiting for canvas-ctx to be ready.
 * We are generous here because we don't want to timeout too early
 */
const CANVAS_CTX_TIMEOUT_PERIOD = 3 * 60 * 1000; // 3 minutes

export class CanvasCtx {
  /**
   * Simply for debugging purposes - give each a CanvasCtx a number.
   */
  private _index = gCanvasCtxIndex++;
  private ccRegistry: CodeComponentsRegistry;

  _$viewport: /*TWZ*/ JQuery<HTMLIFrameElement>;
  _win: /*TWZ*/ typeof window;
  private _frameState: FrameState | undefined;
  _$doc: /*TWZ*/ JQuery<HTMLDocument>;
  _controlStyleNode: HTMLStyleElement;
  _$html: /*TWZ*/ JQuery;
  _$head: /*TWZ*/ JQuery;
  _$userBody: /*TWZ*/ JQuery;
  _$body: JQuery;
  _keyAdjustment: null | ((key: string) => string);
  _name: string;

  Sub: SubDeps;

  private bodySizeCleanup: (() => void) | undefined;
  private readonly pendingBodyWaits = new Set<() => void>();
  private disposals: (() => void)[] = [];

  readonly registrations = new CanvasRegistrations();
  installedHostLessPkgs = new Set<string>();
  private installedHostLessVariants = new Map<string, boolean>();
  private installedPackageIcons = new Map<string, Set<string>>();
  private installedPackageIconsAll = new Set<string>();
  private usedPackages: CanvasHostlessInputs | undefined;
  private _hostLessPkgsLock = Promise.resolve();

  get hostLessPkgsLock() {
    return this._hostLessPkgsLock;
  }

  constructor({
    $viewport,
    name,
  }: {
    $viewport: JQuery<HTMLIFrameElement>;
    name: string;
  }) {
    this._$viewport = $viewport;
    this._name = name;
    this._keyAdjustment = null;
  }

  private async updateCcRegistry(requests: readonly HostLessPackageRequest[], sc: StudioCtx) {
    if (this._isDisposed) { return; }
    const previousFetch = this._hostLessPkgsLock;
    this.registrations.begin();
    this._hostLessPkgsLock = previousFetch
      .catch(() => undefined)
      .then(async () => {
        if (this._isDisposed) { return; }
        const currentPackages = new Set(requests.map((request) => request.identity));
        const isIconScopedPackage = (request: HostLessPackageRequest) =>
          (request.name === "antd-icons" || request.name === "material-ui") &&
          !request.authoring &&
          !request.release;
        const packageIconsNeedsInstall = (request: HostLessPackageRequest) => {
          if (!isIconScopedPackage(request)) {
            return false;
          }
          if (this.installedPackageIconsAll.has(request.name)) {
            return false;
          }
          if (!request.iconNames) {
            return true;
          }
          const installed = this.installedPackageIcons.get(request.name);
          return request.iconNames.some((name) => !installed?.has(name));
        };
        const toInstall = requests
          .filter(
            (request) =>
              Boolean(request.authoring) ||
              !this.installedHostLessPkgs.has(request.identity) ||
              this.installedHostLessVariants.get(request.identity) !== Boolean(request.canvasSlim) ||
              packageIconsNeedsInstall(request),
          )
          .map((request) => {
            if (
              isIconScopedPackage(request) &&
              request.iconNames &&
              this.installedHostLessPkgs.has(request.identity)
            ) {
              const installed = this.installedPackageIcons.get(request.name);
              const missing = request.iconNames.filter(
                (name) => !installed?.has(name),
              );
              return Object.freeze({ ...request, iconNames: Object.freeze(missing) });
            }
            return request;
          });
        const requestByIdentity = new Map(toInstall.map((request) => [request.identity, request]));
        const pkgsData = await loadHostLessPackageTargets(
          this._win,
          sc.appCtx.api,
          toInstall,
          getVersionForCanvasPackages(this._win),
        );
        if (this._isDisposed) { return; }
          for (const pkg of this.installedHostLessPkgs) {
            if (!currentPackages.has(pkg)) {
              this.installedHostLessPkgs.delete(pkg);
              this.installedHostLessVariants.delete(pkg);
              if (pkg === "antd-icons" || pkg === "material-ui") {
                this.installedPackageIcons.delete(pkg);
                this.installedPackageIconsAll.delete(pkg);
              }
            }
          }
          for (const [pkg, target] of pkgsData) {
            if (this._isDisposed) { return; }
            const request = requestByIdentity.get(pkg);
            const nextSlim = Boolean(request?.canvasSlim);
            const needsIcons = request ? packageIconsNeedsInstall(request) : false;
            if (
              !this.installedHostLessPkgs.has(pkg) ||
              this.installedHostLessVariants.get(pkg) !== nextSlim ||
              needsIcons
            ) {
              await yieldToMain();
              if (this._isDisposed) { return; }
              await execHostLessPackageTarget(
                this._win,
                pkg,
                target,
                sc.appCtx.topFrameApi?.registerCanvasScript,
              );
              if (this._isDisposed) { return; }
              this.installedHostLessPkgs.add(pkg);
              this.installedHostLessVariants.set(pkg, nextSlim);
              if (request && isIconScopedPackage(request)) {
                if (
                  !request.iconNames ||
                  (request.name === "antd-icons" && (this._win as any).__PlasmicAntdIconsFull)
                ) {
                  this.installedPackageIconsAll.add(request.name);
                } else {
                  let installed = this.installedPackageIcons.get(request.name);
                  if (!installed) {
                    installed = new Set<string>();
                    this.installedPackageIcons.set(request.name, installed);
                  }
                  for (const name of request.iconNames) {
                    installed.add(name);
                  }
                }
              }
            }
          }
          // Clear the memoized map
          this.ccRegistry?.clear();
          this.registrations.refresh();
      })
      .finally(() => {
        this.registrations.end();
      });
    await this._hostLessPkgsLock;
  }

  isUpdatingCcRegistry() {
    return this.registrations.loadingStore.getState();
  }

  private updatePkgsList(requests: readonly HostLessPackageRequest[], sc: StudioCtx) {
    if (requests.length || this.installedHostLessPkgs.size) {
      spawn(this.updateCcRegistry(requests, sc));
    }
  }

  setInteractiveMode(interactive: boolean) {
    if (interactive) {
      this._$html.addClass("__interactive_canvas");
      this._$html.removeClass("__non_interactive_canvas");
    } else {
      this._$html.addClass("__non_interactive_canvas");
      this._$html.removeClass("__interactive_canvas");
    }
  }

  /**
   * Creates the canvas overlay which covers the non-interactive canvas to prevent interactions
   * See canvas-overlay.md
   * @param arenaFrame
   */
  createCanvasOverlay(arenaFrame: ArenaFrame) {
    this._$body.append(
      $("<div />").attr({
        class: "__wab_canvas_overlay __wab_canvas_overlay_bottom_right",
        "data-frame-uid": arenaFrame.uid,
      }),
      $("<div />").attr({
        class: "__wab_canvas_overlay __wab_canvas_overlay_top_left",
        "data-frame-uid": arenaFrame.uid,
      }),
    );
  }

  /**
   * Reset canvas overlay to default state, which is to cover the whole canvas
   */
  resetCanvasOverlay() {
    this._$body.find(".__wab_canvas_overlay").css("clip-path", "none");
  }

  /**
   * Removes a rectangular region (corresponding to the Slatejs text editor) from the canvas overlay,
   * to enable interactions within that area.
   */
  updateCanvasOverlay(excludingRect: DOMRect) {
    const { top, bottom, right, left } = excludingRect;
    // we break the canvas overlay into two parts
    // one that covers the area to the top and left of the excluded rect
    this._$body
      .find(".__wab_canvas_overlay_top_left")
      .css(
        "clip-path",
        `polygon(0 0, 100% 0, 100% ${top}px, ${left}px ${top}px, ${left}px 100%, 0 100%)`,
      );
    // the other that covers the area to the bottom and right of the excluded rect
    this._$body
      .find(".__wab_canvas_overlay_bottom_right")
      .css(
        "clip-path",
        `polygon(100% ${top}px, ${right}px ${top}px, ${right}px ${bottom}px, ${left}px ${bottom}px, ${left}px 100%, 100% 100%)`,
      );
  }

  async *initViewPort(
    $viewport: JQuery<HTMLIFrameElement>,
    arenaFrame: ArenaFrame,
    sc: StudioCtx,
  ) {
    if (this._isDisposed) { return; }
    this._$viewport = $viewport;
    this._win = ensure(
      $viewport.get(0).contentWindow as typeof window,
      "Failed to get contentWindow from canvas viewport",
    );
    this._frameState = globalHookCtx.createFrameState({
      uid: arenaFrame.uid,
      objectPrototype: this._win.Object.prototype,
    });
    const runtimeWindow = this._win;
    const onError = (event: ErrorEvent) => {
      if (!this._isDisposed) { handleCanvasError(event.error); }
    };
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      if (!this._isDisposed) { handleCanvasError(event.reason); }
    };
    runtimeWindow.addEventListener("error", onError);
    runtimeWindow.addEventListener("unhandledrejection", onUnhandledRejection);
    this.disposals.push(() => {
      runtimeWindow.removeEventListener("error", onError);
      runtimeWindow.removeEventListener("unhandledrejection", onUnhandledRejection);
    });
    const doc = this._win.document;
    const $doc = (this._$doc = $(doc) as JQuery<HTMLDocument>);
    // This document can end before the owning Studio editor unmounts.
    this.disposals.push(
      trackFrameInteractions(doc, (interaction) =>
        dispatchFrameInteraction(document, interaction),
      ),
    );

    this._$html = $doc.find("html");
    this._$head = this._$html.find("head");
    this._controlStyleNode = upsertJQSelector(
      "style#controlStyles",
      () => this._$head.append($("<style />").attr({ id: "controlStyles" })),
      this._$head,
    )[0] as HTMLStyleElement;
    upsertJQSelector(
      `link[href='${getStaticBaseUrl()}/styles/canvas/canvas.${
        ENV.COMMITHASH
      }.css']`,
      () =>
        this._$head.append(
          $("<link />").attr({
            rel: "stylesheet",
            type: "text/css",
            href: `${getStaticBaseUrl()}/styles/canvas/canvas.${
              ENV.COMMITHASH
            }.css`,
            crossOrigin: "anonymous",
          }),
        ),
      this._$head,
    );
    this._$body = this._$html.find("body").first();
    this.createCanvasOverlay(arenaFrame);
    const hostReadyDone = sc.loadTimings.begin(
      "frame-host-ready",
      arenaFrame.uuid,
    );
    yield "user-body-wait";
    if (this._isDisposed) { return; }
    const userBody = await withTimeout(
      this.waitForUserBody(),
      "Couldn't get userBody",
      CANVAS_CTX_TIMEOUT_PERIOD,
    );
    if (this._isDisposed || !userBody) { return; }
    this._$userBody = userBody;
    hostReadyDone();
    // We reinsert things because some frameworks (Remix Hydrogen dev server) blow away the entire document.
    // We also do it earlier so that we can intercept clicks as much as possible, rather than waiting for __wab_user_body first.
    this._$head = this._$html.find("head");
    this._$body = this._$html.find("body").first();
    // Call after the host renders its user body. Next renders <html> itself, so
    // mutating its class beforehand is seen as a server/client mismatch.
    this.setInteractiveMode(sc.isInteractiveMode);
    upsertJQSelector(
      `link[href='${getStaticBaseUrl()}/styles/canvas/canvas.${
        ENV.COMMITHASH
      }.css']`,
      () =>
        this._$head.append(
          $("<link />").attr({
            rel: "stylesheet",
            type: "text/css",
            href: `${getStaticBaseUrl()}/styles/canvas/canvas.${
              ENV.COMMITHASH
            }.css`,
            crossOrigin: "anonymous",
          }),
        ),
      this._$head,
    );
    if (!this._$body.find(".__wab_canvas_overlay").length) {
      this.createCanvasOverlay(arenaFrame);
    }
    const scriptsDone = sc.loadTimings.begin("frame-runtime", arenaFrame.uuid);
    yield "script-wait";
    if (this._isDisposed) { return; }
    if (isBuiltinStudioDocument() && !(this._win as any).__Sub?.Antd6) {
      await ensureCanvasBaseRuntime(this._win);
    } else {
      await ensureCanvasRuntime(this._win);
    }
    if (this._isDisposed) { return; }
    await yieldToMain();
    if (this._isDisposed) { return; }
    await withTimeout(
      scriptExecUrl(
        this._win,
        getReactWebBundleUrl(),
        () => getReactWebBundle(),
      ),
      "Couldn't get reactWebBundle.",
      CANVAS_CTX_TIMEOUT_PERIOD,
    );
    if (this._isDisposed) { return; }

    scriptsDone();
    (this._win as any).__PLASMIC__ = {
      EXECUTE_SERVER_QUERY: sc.executeServerQuery,
    } as PlasmicWindowInternals;
    // Overwrite the default executePlasmicDataOp with a custom one for in-studio use
    (this._win as any).__PLASMIC_EXECUTE_DATA_OP = sc.executePlasmicDataOp;
    // Cache interaction information in studio
    (this._win as any).__PLASMIC_CACHE_$STEP_VALUE = sc.save$stepValue;
    (this._win as any).__PLASMIC_CACHE_EVENT_ARGS = sc.saveInteractionArgs;
    (this._win as any).__PLASMIC_MUTATE_DATA_OP =
      sc.refreshFetchedDataFromPlasmicQuery;
    (this._win as any).__PLASMIC_GET_ALL_CACHE_KEYS = sc.getAllDataOpCacheKeys;
    (this._win as any).__PLASMIC_STUDIO_PATH = sc.getCurrentPathName;

    this.usedPackages?.dispose();
    // Custom Hosts own opaque code and may select components at runtime.
    this.usedPackages = new CanvasHostlessInputs(sc, (requests) => this.updatePkgsList(requests, sc), isBuiltinStudioDocument() ? arenaFrame : undefined);
    const hostlessDone = sc.loadTimings.begin(
      "frame-component-packages",
      arenaFrame.uuid,
    );
    yield "hostless-wait";
    if (this._isDisposed) { return; }
    await withTimeout(
      this.hostLessPkgsLock,
      "Couldn't acquire hostLessPkgsLock.",
      CANVAS_CTX_TIMEOUT_PERIOD,
    );

    if (this._isDisposed) { return; }
    hostlessDone();
    let dataSources: SubDeps["dataSources"] = (this._win as any)
      .__PlasmicDataSourcesBundle;
    // Also need to check usePlasmicDataConfig() as usePlasmicInvalidate() and
    // usePlasmicQueries() depend on it, and usePlasmicDataConfig() is
    // actually re-exported from @plasmicapp/query, so just because
    // usePlasmicInvalidate() exists doesn't mean usePlasmicDataConfig() exists.
    // That's because data-sources is provided by react-web, but query is provided
    // by the user's custom host. This also applies to usePlasmicQueries.
    if (dataSources && typeof dataSources.usePlasmicDataConfig !== "function") {
      dataSources = {
        ...dataSources,
        usePlasmicDataConfig: undefined,
        usePlasmicInvalidate: undefined,
        usePlasmicQueries: undefined,
      };
    }

    this.Sub = {
      ...(this._win as any).__Sub,
      ...(this._win as any).__CanvasPkgs,
      ...(this._win as any).__PlasmicCanvasReactRuntime,
      reactWeb: (this._win as any).__PlasmicReactWebBundle,
      dataSources,
      dataSourcesContext: (this._win as any).__PlasmicDataSourcesContextBundle,
    };

    this.ccRegistry = new CodeComponentsRegistry(
      this._win,
      getBuiltinComponentRegistrations(this.Sub),
    );
    this.registrations.install(this.ccRegistry);

    spawn(
      this.waitForUserBody().then(($userBody) => {
        if (!this._isDisposed && $userBody) {
          this.observeUserBodySize(sc, arenaFrame, $userBody[0]);
        }
      }),
    );

    yield "done";
  }

  private observeUserBodySize(
    sc: StudioCtx,
    arenaFrame: ArenaFrame,
    userBody: HTMLElement,
  ) {
    this.bodySizeCleanup?.();
    if (this._isDisposed) { return; }
    let closed = false;
    let pendingFrame: number | undefined;
    let pendingPersistTimer: number | undefined;
    const HUG_SIZE_PERSIST_DEBOUNCE_MS = 400;
    const MAX_RESIZES_WITHOUT_USER_EDIT = 16;
    let resizeObserverLastChangeCounter = sc._changeCounter;
    let expectedSelfChangeCounter: number | undefined;
    let resizeObserverResizeCounter = 0;
    let resizeObserverLastFullPageHeight = sc.fullPageHeight;
    let resizeObserverLastWidthMode = getFrameWidthMode(arenaFrame);
    let resizeObserverLastHeightMode = getFrameHeightMode(arenaFrame);
    let width = 0;
    let height = 0;
    let rootHeight = 0;
    let observedRoot: HTMLElement | null = null;
    const resetLoopGuardIfInputsChanged = () => {
      if (
        expectedSelfChangeCounter !== undefined &&
        sc._changeCounter === expectedSelfChangeCounter
      ) {
        resizeObserverLastChangeCounter = sc._changeCounter;
        expectedSelfChangeCounter = undefined;
      }
      const currentWidthMode = getFrameWidthMode(arenaFrame);
      const currentHeightMode = getFrameHeightMode(arenaFrame);
      if (
        resizeObserverLastChangeCounter !== sc._changeCounter ||
        resizeObserverLastFullPageHeight !== sc.fullPageHeight ||
        resizeObserverLastWidthMode !== currentWidthMode ||
        resizeObserverLastHeightMode !== currentHeightMode
      ) {
        resizeObserverLastChangeCounter = sc._changeCounter;
        resizeObserverLastFullPageHeight = sc.fullPageHeight;
        resizeObserverLastWidthMode = currentWidthMode;
        resizeObserverLastHeightMode = currentHeightMode;
        resizeObserverResizeCounter = 0;
      } else {
        resizeObserverResizeCounter++;
      }
    };
    const readEntrySize = (entry: ResizeObserverEntry) => {
      const boxSize = entry.borderBoxSize?.[0];
      const nextWidth = boxSize?.inlineSize ?? entry.contentRect.width;
      const nextHeight = boxSize?.blockSize ?? entry.contentRect.height;
      return {
        width: Number.isFinite(nextWidth) ? Math.round(nextWidth) : 0,
        height: Number.isFinite(nextHeight) ? Math.round(nextHeight) : 0,
      };
    };
    const clearTransientHugMins = (): boolean => {
      let changed = false;
      if (observedRoot) {
        if (observedRoot.style.minWidth) {
          observedRoot.style.minWidth = "";
          changed = true;
        }
        if (observedRoot.style.minHeight) {
          observedRoot.style.minHeight = "";
          changed = true;
        }
        if (clearHugHeightRootAttr(observedRoot)) {
          changed = true;
        }
        if (clearHugMinHeights(observedRoot)) {
          changed = true;
        }
      }
      return changed;
    };
    const canPersistHugSize = () =>
      !sc.isPublishedTemplate &&
      sc.canEditProject() &&
      sc.canEditBranch() &&
      sc.canEditComponent(arenaFrame.container.component);
    const cancelPendingPersist = () => {
      if (pendingPersistTimer !== undefined) {
        window.clearTimeout(pendingPersistTimer);
        pendingPersistTimer = undefined;
      }
    };
    const schedulePersistHugSize = () => {
      if (closed || this._isDisposed || !canPersistHugSize()) {
        return;
      }
      cancelPendingPersist();
      pendingPersistTimer = window.setTimeout(() => {
        pendingPersistTimer = undefined;
        if (closed || this._isDisposed || !canPersistHugSize()) {
          return;
        }
        if (sc.isChanging() || sc.hasPendingModelChanges()) {
          schedulePersistHugSize();
          return;
        }
        const nextWidth = isWidthHug(arenaFrame)
          ? measuredFrameWidth(arenaFrame, getFrameWidth(arenaFrame))
          : undefined;
        const nextHeight = isHeightHug(arenaFrame)
          ? measuredFrameHeight(arenaFrame, getFrameHeight(arenaFrame))
          : undefined;
        const shouldPersistWidth =
          nextWidth !== undefined &&
          nextWidth !== getFrameAuthoredWidth(arenaFrame);
        const shouldPersistHeight =
          nextHeight !== undefined &&
          nextHeight !== getFrameAuthoredHeight(arenaFrame);
        if (!shouldPersistWidth && !shouldPersistHeight) {
          return;
        }
        spawn(
          (async () => {
            let expectedCounter: number | undefined;
            await sc.changeUnsafe(
              () => {
                if (closed || this._isDisposed) {
                  return;
                }
                let mutated = false;
                if (
                  shouldPersistWidth &&
                  isWidthHug(arenaFrame) &&
                  nextWidth !== undefined &&
                  getFrameAuthoredWidth(arenaFrame) !== nextWidth
                ) {
                  setFrameAuthoredWidth(arenaFrame, nextWidth);
                  mutated = true;
                }
                if (
                  shouldPersistHeight &&
                  isHeightHug(arenaFrame) &&
                  nextHeight !== undefined &&
                  getFrameAuthoredHeight(arenaFrame) !== nextHeight
                ) {
                  setFrameAuthoredHeight(arenaFrame, nextHeight);
                  mutated = true;
                }
                if (mutated) {
                  expectedCounter = sc._changeCounter + 1;
                  expectedSelfChangeCounter = expectedCounter;
                }
              },
              { skipUndoLog: true },
            );
            // Our own hug-size sync should not reset the ResizeObserver loop guard.
            if (!closed && expectedCounter !== undefined) {
              if (sc._changeCounter === expectedCounter) {
                resizeObserverLastChangeCounter = sc._changeCounter;
              }
              if (expectedSelfChangeCounter === expectedCounter) {
                expectedSelfChangeCounter = undefined;
              }
            }
          })(),
        );
      }, HUG_SIZE_PERSIST_DEBOUNCE_MS);
    };
    const needsHugSizePersist = () =>
      (isWidthHug(arenaFrame) &&
        measuredFrameWidth(arenaFrame, getFrameWidth(arenaFrame)) !==
          getFrameAuthoredWidth(arenaFrame)) ||
      (isHeightHug(arenaFrame) &&
        measuredFrameHeight(arenaFrame, getFrameHeight(arenaFrame)) !==
          getFrameAuthoredHeight(arenaFrame));
    const measureAndApply = () => {
      if (closed) { return; }
      pendingFrame = undefined;
      const hugW = isWidthAutoDerived(arenaFrame);
      const hugH = isHeightHug(arenaFrame);
      let measuredW = width;
      let measuredH = hugH && observedRoot ? rootHeight : height;

      if (observedRoot && (hugW || hugH)) {
        const computed = measureHugRootSize(observedRoot, {
          hugWidth: hugW,
          hugHeight: hugH,
          fallbackWidth: width,
          fallbackHeight: rootHeight || height,
          mutationObserver: rootMutationObserver,
        });
        if (hugW) {
          measuredW = computed.width;
        }
        if (hugH) {
          measuredH = computed.height;
        }
      } else if (observedRoot && !hugW && !hugH) {
        if (clearTransientHugMins()) {
          rootMutationObserver?.takeRecords();
        }
      }

      let didResize = false;
      let nextWidthToApply: number | undefined;
      let nextHeightToApply: number | undefined;

      if (hugW && measuredW > 0) {
        const frameWidth = getFrameWidth(arenaFrame);
        const nextWidth = measuredFrameWidth(arenaFrame, measuredW);
        if (nextWidth !== frameWidth) {
          didResize = true;
          nextWidthToApply = measuredW;
        }
      }
      if (isHeightAutoDerived(arenaFrame) && measuredH > 0) {
        const frameHeight = getFrameHeight(arenaFrame);
        // The user body of a bounded device contains its safe viewport.
        // getFrameHeight() describes the whole display, including system UI.
        const nextHeight = measuredFrameHeight(arenaFrame, measuredH);
        if (nextHeight !== frameHeight) {
          didResize = true;
          nextHeightToApply = measuredH;
        }
      }
      if (!didResize) {
        if (
          resizeObserverResizeCounter < MAX_RESIZES_WITHOUT_USER_EDIT &&
          needsHugSizePersist()
        ) {
          schedulePersistHugSize();
        }
        return;
      }
      // We need to resize, but we want to limit how many resizes
      // happen without user-edits (as measured by sc._changeCounter)
      resetLoopGuardIfInputsChanged();

      if (resizeObserverResizeCounter < MAX_RESIZES_WITHOUT_USER_EDIT) {
        // Apply immediately to the transient store so rendering stays crisp,
        // then debounce persisting hug dimensions back to the model without
        // creating undo entries. Non-hug auto-derived page heights stay transient.
        if (nextWidthToApply !== undefined) {
          updateAutoDerivedFrameWidth(arenaFrame, nextWidthToApply);
        }
        if (nextHeightToApply !== undefined) {
          updateAutoDerivedFrameHeight(arenaFrame, nextHeightToApply);
        }
        if (needsHugSizePersist()) {
          schedulePersistHugSize();
        }
      } else if (
        resizeObserverResizeCounter === MAX_RESIZES_WITHOUT_USER_EDIT
      ) {
        // If no changes happened, and we resized a bunch of times anyway,
        // then there's probably a code component messing with our size (e.g. 100vh/100vw)
        // See https://app.shortcut.com/plasmic/story/23759/high-pri-infinitely-expanding-canvas-when-css-overflows-vertically
        notification.warning({
          message: translate(
            getUiLocale(),
            "Incompatible height in {part1}",
            { part1: String(sc.tplMgr().describeArenaFrame(arenaFrame)) },
          ),
          description: translate(
            getUiLocale(),
            "We've stopped auto-growing the height of this artboard. There may be a code component with incompatible height (e.g. 100vh, 110%, calc(100%+300px)), which will cause the artboard to grow forever. You can fix this by setting the height of the code component instance within the Studio, which will allow us to cap the height to device height in the artboard",
          ),
          duration: 0,
        });
      }
    };
    const scheduleMeasure = () => {
      if (closed || pendingFrame !== undefined) {
        return;
      }
      // Coalesce measurements into the next paint without waiting for content
      // to stop resizing, so height/width toggles update promptly.
      pendingFrame = window.requestAnimationFrame(measureAndApply);
    };
    const observer = new ResizeObserver((entries: ResizeObserverEntry[]) => {
      if (closed) { return; }
      for (const entry of entries) {
        const size = readEntrySize(entry);
        if (observedRoot && entry.target === observedRoot) {
          width = size.width;
          rootHeight = size.height;
        } else {
          height = size.height;
          if (!observedRoot && size.width > 0) {
            width = size.width;
          }
        }
      }
      scheduleMeasure();
    });
    const syncObservedRoot = (scheduleOnHug = false) => {
      const nextRoot = userBody.querySelector<HTMLElement>(".__wab_root");
      if (nextRoot !== observedRoot) {
        if (observedRoot) {
          clearTransientHugMins();
          observer.unobserve(observedRoot);
        }
        observedRoot = nextRoot;
        if (observedRoot) {
          observer.observe(observedRoot);
        }
      }
      if (scheduleOnHug && (isWidthAutoDerived(arenaFrame) || isHeightHug(arenaFrame))) {
        scheduleMeasure();
      }
    };
    const rootMutationObserver = typeof MutationObserver === "function"
      ? new MutationObserver(() => syncObservedRoot(true))
      : undefined;
    rootMutationObserver?.observe(userBody, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class"],
    });
    const fullHeightObserver = observeFullHeightExpansion(userBody);
    this.fullHeightScheduleSync = fullHeightObserver.scheduleSync;
    const dispose = () => {
      if (closed) { return; }
      closed = true;
      observer.disconnect();
      rootMutationObserver?.disconnect();
      clearTransientHugMins();
      fullHeightObserver.dispose();
      if (this.fullHeightScheduleSync === fullHeightObserver.scheduleSync) {
        this.fullHeightScheduleSync = undefined;
      }
      if (pendingFrame !== undefined) { window.cancelAnimationFrame(pendingFrame); pendingFrame = undefined; }
      cancelPendingPersist();
      if (this.bodySizeCleanup === dispose) { this.bodySizeCleanup = undefined; }
    };
    this.bodySizeCleanup = dispose;
    observer.observe(userBody);
    syncObservedRoot(false);
  }

  private async waitForUserBody(): Promise<JQuery<HTMLElement> | undefined> {
    if (this._isDisposed) { return undefined; }
    const getBody = () => {
      // Some frameworks or dev servers (Remix Hydrogen on Oxygen local dev server) can end up blowing away the entire document, so _$html would be an old unmounted handle.
      this._$html = this._$doc.find("html");
      const $userBody = this._$html.find(".__wab_user-body").first();
      if ($userBody.length > 0) {
        return $userBody;
      }
      return undefined;
    };

    const $maybeUserBody = getBody();
    if ($maybeUserBody) {
      // Already there!
      return $maybeUserBody;
    }

    return new Promise((resolve) => {
      let finished = false;
      const finish = ($userBody: JQuery<HTMLElement> | undefined) => {
        if (finished) { return; }
        finished = true;
        observer.disconnect();
        window.clearInterval(intervalId);
        this.pendingBodyWaits.delete(cancel);
        resolve($userBody);
      };
      const cancel = () => finish(undefined);
      const check = () => {
        const $userBody = getBody();
        if ($userBody) { finish($userBody); }
      };
      const observer = new MutationObserver(check);
      observer.observe(this._$body.get(0), { childList: true, subtree: true });
      // Some hosts do not deliver mutation records while an iframe is hidden.
      const intervalId = window.setInterval(check, 500);
      this.pendingBodyWaits.add(cancel);
    });
  }

  getRegisteredCodeComponents(): ComponentRegistration[] {
    return this.ccRegistry.getRegisteredCodeComponents();
  }

  getRegisteredCodeComponentsMap() {
    return this.ccRegistry.getRegisteredCodeComponentsMap();
  }

  getRegisteredCodeComponentsAndContextsMap() {
    return this.ccRegistry.getRegisteredComponentsAndContextsMap();
  }

  getRegisteredFunctions(): CustomFunctionRegistration[] {
    return this.ccRegistry.getRegisteredFunctions();
  }

  getRegisteredFunctionsMap() {
    return this.ccRegistry.getRegisteredFunctionsMap();
  }

  getRegisteredLibraries(): CodeLibraryRegistration[] {
    return this.ccRegistry.getRegisteredLibraries();
  }

  /**
   * Finds the actual target element under the canvas overlay (the layer that covers the non-interactive canvas)
   * @param x x coordinate of the click event
   * @param y y coordinate of the click event
   * @returns the nearest element under the canvas overlay, to be focused as a result of the click
   */
  getActualTargetUnderCanvasOverlay(x: number, y: number): Element | undefined {
    const doc = this.$doc().get(0);
    const view = doc.defaultView ?? window;
    const iframe = this.$viewport()?.[0] as HTMLIFrameElement | undefined;
    const canvasScale =
      iframe && iframe.offsetWidth > 0
        ? iframe.getBoundingClientRect().width / iframe.offsetWidth
        : 1;
    return pickCanvasTargetFromStack(doc.elementsFromPoint(x, y), x, y, view, {
      isCanvasOverlay: (elt) => isCanvasOverlay($(elt as HTMLElement)),
      canvasScale,
    });
  }

  // We cannot evaluate it in constructor since by then, the tplRoot hasn't
  // been rendered yet.
  $eltForTplRoot() {
    return this.$wabRoot().children().first();
  }

  private $wabRoot() {
    return this._$userBody.find(".__wab_root").first();
  }

  // These are elements that is not from the components in the canvas.
  $wabInternalElements() {
    return [this._$userBody, this.$wabRoot()];
  }

  $head() {
    return this._$head;
  }

  viewportOffset() {
    return this.viewportContainerOffset();
  }
  viewportContainerOffset() {
    const viewportContainer = this.viewportContainer();
    return {
      top: viewportContainer.offsetTop + this.viewport().offsetTop,
      left: viewportContainer.offsetLeft + this.viewport().offsetLeft,
    };
  }
  // Get the bounding box of the frame, which includes everything in the
  // FrameContainer. Currently it includes the iframe and the frame label.
  contentAreaBB() {
    const viewportContainer = this.viewportContainer();
    let bb = Box.fromRect(viewportContainer.getBoundingClientRect());
    $(viewportContainer)
      .children()
      .each((index, elem) => {
        if (getComputedStyle(elem).position === "absolute") {
          bb = bb.merge(elem.getBoundingClientRect());
        }
      });
    return bb.rect();
  }
  viewportContainer() {
    return ensure(
      this.viewport().parentElement,
      "Failed to get parentElement from viewport",
    );
  }
  viewport() {
    return ensureInstance(this.$viewport()[0], HTMLIFrameElement);
  }
  $viewport() {
    return this._$viewport;
  }
  win() {
    return this._win;
  }

  get frameState() {
    return ensure(this._frameState, "CanvasCtx hasn't been initialized");
  }

  $doc() {
    return this._$doc;
  }
  doc(): HTMLDocument {
    return this.$doc().get(0) as any as HTMLDocument;
  }
  $body() {
    return this._$body;
  }
  // This is the actual div representing the page body.
  $userBody() {
    return this._$userBody;
  }
  // This is body's parent, and also contains modals/popups, where event
  // listeners, selection logic, etc. should still work.
  $html() {
    return this._$html;
  }
  controlStyleSheet() {
    return this._controlStyleNode.sheet as CSSStyleSheet;
  }
  private visibleDisplayClasses = new Map<string, string>();

  /** Reveal an instance through its existing className contract, including code components. */
  getVisibleDisplayClass(display: string) {
    let name = this.visibleDisplayClasses.get(display);
    if (!name) {
      name = `__wab_canvas_visible_${this.visibleDisplayClasses.size}`;
      const sheet = this.controlStyleSheet();
      sheet.insertRule(`html body .${name} { display: ${display} !important; }`, sheet.cssRules.length);
      this.visibleDisplayClasses.set(display, name);
    }
    return name;
  }
  getRange(..._args) {
    return domMod.range(this.doc());
  }
  setRange(start?: NodeAndOffset, end?: NodeAndOffset) {
    return domMod.range(this.doc(), start, end);
  }
  clearRange(..._args) {
    return domMod.clearRange(this.doc());
  }
  setKeyAdjustment(_keyAdjustment) {
    this._keyAdjustment = _keyAdjustment;
  }

  refreshFetchedDataFromPlasmicQuery(invalidateKey?: string) {
    const maybeExistingMutateAllKeysFn = (this._win as any).__SWRMutateAllKeys;
    if (typeof maybeExistingMutateAllKeysFn === "function") {
      maybeExistingMutateAllKeysFn(invalidateKey);
    }
  }

  private _outlineModeRules: CSSRule[] = [];
  private readonly outlineModeListeners = new Set<() => void>();

  subscribeOutlineMode(listener: () => void): () => void {
    if (this._isDisposed) {
      return () => undefined;
    }
    this.outlineModeListeners.add(listener);
    return () => {
      this.outlineModeListeners.delete(listener);
    };
  }

  setOutlineMode(mode: boolean) {
    const ss = this.controlStyleSheet();
    if (mode) {
      this._outlineModeRules = [];
      const addRule = (ruleText: string) => {
        // sessionstack.js intercepts the insertRule method such that it
        // suppresses the return value. So we use explicit index here.
        ss.insertRule(ruleText, 0);
        this._outlineModeRules.push(ss.cssRules[0]);
      };
      // Draw outline for all "real" boxes, which are all the tags we create
      addRule(`
        .__wab_tag, .__wab_instance, .__wab_text {
          outline: 1px dotted rgba(0, 0, 255, .5) !important;
          outline-offset: 1px !important;
          -webkit-text-stroke: 1px #aaa !important;
          -webkit-text-fill-color: white !important;
          opacity: 1 !important;
        }
      `);

      // Hide box-shadow and border for all elements, including ones that don't
      // correspond to a ValTag (for example, inside foreign components)
      addRule(`
        * {
          box-shadow: none !important;
          border: none !important;
          background: none !important;
        }
      `);

      // Hide placeholders (but keep their size)
      addRule(`
        .__wab_placeholder {
          visibility: hidden;
        }
      `);
      addRule(`
        .__wab_flex-item {
          opacity: 1 !important;
        }
      `);
    } else {
      for (const rule of this._outlineModeRules) {
        const index = L.indexOf(ss.cssRules, rule);
        ss.deleteRule(index);
      }
      this._outlineModeRules = [];
    }
    for (const listener of this.outlineModeListeners) {
      listener();
    }
  }
  isOutlineMode() {
    return this._outlineModeRules.length > 0;
  }

  private frameInfoOwner: CanvasFrameInfoOwner | undefined;
  private fullHeightScheduleSync: (() => void) | undefined;

  syncFrameInfo(viewCtx: ViewCtx) {
    if (this._isDisposed || !this.frameInfoOwner) {
      return;
    }
    assert(this.frameInfoOwner.viewCtx === viewCtx, "Canvas frame belongs to another view");
    this.frameInfoOwner.sync();
  }

  /** Prepare only an established frame; an unevaluated frame has no consumers. */
  prepareFrameInfo(viewCtx: ViewCtx): () => void {
    if (this._isDisposed || !this.frameInfoOwner) { return () => undefined; }
    assert(this.frameInfoOwner.viewCtx === viewCtx, "Canvas frame belongs to another view");
    return this.frameInfoOwner.prepare();
  }

  frameInfo(viewCtx: ViewCtx) {
    assert(!this._isDisposed, "Cannot read frame inputs for a disposed canvas");
    this.frameInfoOwner ??= new CanvasFrameInfoOwner(viewCtx);
    assert(this.frameInfoOwner.viewCtx === viewCtx, "Canvas frame belongs to another view");
    return this.frameInfoOwner.store;
  }

  rerender(children: React.ReactNode, viewCtx: ViewCtx) {
    const frameInfo = this.frameInfo(viewCtx);
    this.syncFrameInfo(viewCtx);

    const r = this.Sub.React.createElement;

    const node = r(
      this.Sub.CanvasFrame,
      {
        frameInfo,
        currentUser: viewCtx.studioCtx.currentAppUserStore,
        lifetime: viewCtx.disposeSignal,
        DataSourceProvider: this.Sub.dataSourcesContext.PlasmicDataSourceContextProvider,
      },
      children,
    );

    this.Sub.hostUtils.setPlasmicRootNode(node);
    this.fullHeightScheduleSync?.();
  }

  private _isDisposed = false;
  dispose() {
    if (this._isDisposed) {
      return;
    }
    this._isDisposed = true;
    this.bodySizeCleanup?.();

    if (this.Sub) {
      // Unmount the canvas tree so the effects inside it are cleaned up, since
      // they reference this frame. The frame may already be detached, and then
      // its scheduler never runs, so render synchronously.
      try {
        this.Sub.ReactDOM.flushSync(() =>
          this.Sub.hostUtils.setPlasmicRootNode(null),
        );
      } catch (err) {
        console.error("Failed to unmount canvas", this._name, err);
      }
      disposeCanvasFactories(this.Sub);
      disposeCanvasFactories(this.Sub.React);
    }
    this._frameState?.dispose();
    this._frameState = undefined;
    this.frameInfoOwner?.dispose();
    this.frameInfoOwner = undefined;
    this.usedPackages?.dispose(); this.usedPackages = undefined;
    this.registrations.dispose();
    this.outlineModeListeners.clear();
    for (const dispose of this.disposals) {
      dispose();
    }
    for (const cancel of this.pendingBodyWaits) { cancel(); }
  }
}

function handleCanvasError(err: any) {
  if (err) {
    // Check if the error was created in Studio iframe
    let proto = err;
    let studioIframeProto: any = Object;
    while (Object.getPrototypeOf(proto) != null) {
      proto = Object.getPrototypeOf(proto);
    }
    while (Object.getPrototypeOf(studioIframeProto) != null) {
      studioIframeProto = Object.getPrototypeOf(studioIframeProto);
    }
    if (proto === studioIframeProto) {
      // If so, handle the error
      handleError(normalizeError(err));
    }
  }
}

function clearHugHeightRootAttr(rootEl: HTMLElement): boolean {
  let changed = false;
  for (const el of Array.from(rootEl.querySelectorAll<HTMLElement>(`[${HUG_HEIGHT_ROOT_ATTR}]`))) {
    el.removeAttribute(HUG_HEIGHT_ROOT_ATTR);
    changed = true;
  }
  return changed;
}

const HUG_HEIGHT_ROOT_ATTR = "data-wab-hug-height-root";
const HUG_MIN_HEIGHT_ATTR = "data-wab-hug-min-height";
const SCROLLABLE_OVERFLOW_RE = /^(auto|scroll|overlay)$/;
const originalMinHeights = new WeakMap<HTMLElement, string>();

const NON_LAYOUT_TAGS = new Set(["STYLE", "SCRIPT", "LINK", "META", "TEMPLATE"]);

function getOverflowY(style: CSSStyleDeclaration): string {
  if (style.overflowY) {
    return style.overflowY;
  }
  const parts = style.overflow.trim().split(/\s+/);
  return parts[1] ?? parts[0] ?? "";
}

function clearHugMinHeights(rootEl: HTMLElement): boolean {
  let changed = false;
  for (const el of Array.from(rootEl.querySelectorAll<HTMLElement>(`[${HUG_MIN_HEIGHT_ATTR}]`))) {
    const prev = originalMinHeights.get(el) ?? "";
    originalMinHeights.delete(el);
    if (el.style.minHeight !== prev) {
      el.style.minHeight = prev;
    }
    el.removeAttribute(HUG_MIN_HEIGHT_ATTR);
    changed = true;
  }
  return changed;
}

function getContainingBlock(
  el: HTMLElement,
  authoredRoot: HTMLElement,
  view: (Window & typeof globalThis) | null,
): HTMLElement {
  const offsetParent = el.offsetParent;
  if (
    offsetParent &&
    isHtmlElement(offsetParent, view) &&
    (offsetParent === authoredRoot || authoredRoot.contains(offsetParent))
  ) {
    return offsetParent;
  }
  for (let p = el.parentElement; p && p !== authoredRoot; p = p.parentElement) {
    const pos = view?.getComputedStyle(p).position;
    if (pos && pos !== "static") {
      return p;
    }
  }
  return authoredRoot;
}

function hasHiddenOrFixedAncestor(
  el: HTMLElement,
  stopAt: HTMLElement,
  view: (Window & typeof globalThis) | null,
): boolean {
  for (let curr: HTMLElement | null = el; curr && curr !== stopAt; curr = curr.parentElement) {
    const st = view?.getComputedStyle(curr);
    if (st?.display === "none" || st?.visibility === "hidden" || st?.position === "fixed") {
      return true;
    }
  }
  return false;
}

/** Expand positioned containing blocks whose collapsed percentage height crushed
 * bottom-pinned position:absolute scroll containers (e.g. mobile app screens
 * with fixed header + absolute scrolling body + absolute bottom tab bar). */
function syncAbsoluteScrollContainerMinHeights(
  authoredRoot: HTMLElement,
  view: (Window & typeof globalThis) | null,
): boolean {
  let changed = clearHugMinHeights(authoredRoot);
  const neededByCb = new Map<HTMLElement, number>();
  for (const el of Array.from(authoredRoot.querySelectorAll("*"))) {
    if (!isHtmlElement(el, view) || NON_LAYOUT_TAGS.has(el.tagName)) {
      continue;
    }
    if (
      el.classList.contains("__wab_canvas_overlay") ||
      el.classList.contains("__wab_placeholder")
    ) {
      continue;
    }
    const style = view?.getComputedStyle(el);
    if (!style || style.position !== "absolute") {
      continue;
    }
    if (!SCROLLABLE_OVERFLOW_RE.test(getOverflowY(style))) {
      continue;
    }
    if (hasHiddenOrFixedAncestor(el, authoredRoot, view)) {
      continue;
    }
    if (el.scrollHeight <= el.clientHeight + 2) {
      continue;
    }
    const cb = getContainingBlock(el, authoredRoot, view);
    if (cb === authoredRoot) {
      continue;
    }
    const cbRect = cb.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    let isBottomPinned = false;
    let bottomInset = 0;
    const topPx = parseFloat(style.top || "");
    if (Number.isFinite(topPx)) {
      const prevTop = el.style.top;
      const probeOffset = 10000;
      el.style.top = `${topPx - probeOffset}px`;
      const probeRect = el.getBoundingClientRect();
      el.style.top = prevTop;
      if (Math.abs(probeRect.bottom - elRect.bottom) < probeOffset / 2) {
        isBottomPinned = true;
        // Use probeRect.bottom because when cb is collapsed top wins over bottom
        // in CSS, masking the authored bottom inset.
        bottomInset = Math.max(0, cbRect.bottom - probeRect.bottom);
      }
    }
    if (!isBottomPinned && el.clientHeight > 2) {
      continue;
    }
    const needed = Math.ceil(Math.max(0, elRect.top - cbRect.top) + el.scrollHeight + bottomInset);
    if (needed > (neededByCb.get(cb) ?? 0)) {
      neededByCb.set(cb, needed);
    }
  }
  for (const [cb, needed] of neededByCb) {
    if (needed > cb.getBoundingClientRect().height + 0.5) {
      const cbStyle = view?.getComputedStyle(cb);
      const cbExtraHeight =
        cbStyle?.boxSizing === "content-box"
          ? (parseFloat(cbStyle.paddingTop || "") || 0) +
            (parseFloat(cbStyle.paddingBottom || "") || 0) +
            (parseFloat(cbStyle.borderTopWidth || "") || 0) +
            (parseFloat(cbStyle.borderBottomWidth || "") || 0)
          : 0;
      originalMinHeights.set(cb, cb.style.minHeight);
      cb.setAttribute(HUG_MIN_HEIGHT_ATTR, "true");
      cb.style.minHeight = `${Math.max(0, Math.ceil(needed - cbExtraHeight))}px`;
      changed = true;
    }
  }
  return changed;
}

function findAuthoredHugRoot(rootEl: HTMLElement): HTMLElement | null {
  return rootEl.querySelector<HTMLElement>(".__wab_val_root");
}

function isHtmlElement(
  el: Element,
  view: (Window & typeof globalThis) | null,
): el is HTMLElement {
  // Canvas nodes live inside a child iframe, so parent-window `instanceof HTMLElement` is false.
  return view?.HTMLElement ? el instanceof view.HTMLElement : el instanceof HTMLElement;
}

function collectOuterHugElements(rootEl: HTMLElement): HTMLElement[] {
  const result: HTMLElement[] = [];
  const view = rootEl.ownerDocument.defaultView;
  const shouldSkip = (el: Element) =>
    !isHtmlElement(el, view) ||
    NON_LAYOUT_TAGS.has(el.tagName) ||
    el.classList.contains("__wab_canvas_overlay") ||
    el.classList.contains("__wab_placeholder");
  const authoredRoot = findAuthoredHugRoot(rootEl);
  if (authoredRoot) {
    if (!shouldSkip(authoredRoot)) {
      result.push(authoredRoot);
    }
    for (const child of Array.from(authoredRoot.children)) {
      if (!shouldSkip(child)) {
        result.push(child as HTMLElement);
      }
    }
    return result;
  }
  const visitChildren = (parent: HTMLElement) => {
    for (const child of Array.from(parent.children)) {
      if (shouldSkip(child)) {
        continue;
      }
      const el = child as HTMLElement;
      const style = view?.getComputedStyle(el);
      if (style?.display === "none") {
        continue;
      }
      if (style?.display === "contents") {
        visitChildren(el);
        continue;
      }
      result.push(el);
    }
  };
  visitChildren(rootEl);
  return result;
}

/** Measure a Hug-enabled canvas root using its in-flow box plus outer-layer
 * position:absolute bounds, without injecting extra padding. */
export function measureHugRootSize(
  rootEl: HTMLElement,
  opts: {
    hugWidth: boolean;
    hugHeight: boolean;
    fallbackWidth: number;
    fallbackHeight: number;
    mutationObserver?: MutationObserver;
  },
): { width: number; height: number } {
  const { hugWidth, hugHeight, fallbackWidth, fallbackHeight, mutationObserver } = opts;
  const authoredRoot = findAuthoredHugRoot(rootEl);
  let attrChanged = false;
  if (hugHeight && authoredRoot) {
    if (!authoredRoot.hasAttribute(HUG_HEIGHT_ROOT_ATTR)) {
      clearHugHeightRootAttr(rootEl);
      authoredRoot.setAttribute(HUG_HEIGHT_ROOT_ATTR, "true");
      attrChanged = true;
    }
  } else if (rootEl.querySelector(`[${HUG_HEIGHT_ROOT_ATTR}]`)) {
    clearHugHeightRootAttr(rootEl);
    attrChanged = true;
  }
  const prevMinWidth = rootEl.style.minWidth;
  const prevMinHeight = rootEl.style.minHeight;
  if (hugWidth && prevMinWidth) {
    rootEl.style.minWidth = "";
  }
  if (hugHeight && prevMinHeight) {
    rootEl.style.minHeight = "";
  }
  const view = rootEl.ownerDocument.defaultView;
  let rootRect = rootEl.getBoundingClientRect();
  if (rootRect.width === 0 && rootRect.height === 0) {
    if (hugWidth && prevMinWidth) {
      rootEl.style.minWidth = prevMinWidth;
    }
    if (hugHeight && prevMinHeight) {
      rootEl.style.minHeight = prevMinHeight;
    }
    if (attrChanged || prevMinWidth || prevMinHeight) {
      mutationObserver?.takeRecords();
    }
    return { width: fallbackWidth, height: fallbackHeight };
  }
  if (hugHeight && authoredRoot) {
    if (syncAbsoluteScrollContainerMinHeights(authoredRoot, view)) {
      attrChanged = true;
    }
    rootRect = rootEl.getBoundingClientRect();
  } else if (clearHugMinHeights(rootEl)) {
    attrChanged = true;
    rootRect = rootEl.getBoundingClientRect();
  }
  const rootStyle = view?.getComputedStyle(rootEl);
  const padRight = parseFloat(rootStyle?.paddingRight || "") || 0;
  const padBottom = parseFloat(rootStyle?.paddingBottom || "") || 0;
  let maxRight = rootRect.right;
  let maxBottom = rootRect.bottom;
  let absRight = 0;
  let absBottom = 0;

  for (const el of collectOuterHugElements(rootEl)) {
    const style = view?.getComputedStyle(el);
    if (
      style?.display === "none" ||
      style?.visibility === "hidden" ||
      style?.position !== "absolute"
    ) {
      continue;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      continue;
    }
    if (hugWidth) {
      let effectiveRight = rect.right;
      // When rootEl shrinks to its in-flow width, an auto-width absolute child
      // placed near/past the right edge gets shrink-to-fit clamped (e.g. wrapping
      // to 1 char per line). Probe its unconstrained width by shifting `left`.
      if (rect.right >= rootRect.right - 0.5) {
        const currentLeftPx = parseFloat(style.left || "");
        if (Number.isFinite(currentLeftPx)) {
          const prevLeft = el.style.left;
          const probeOffset = 10000;
          el.style.left = `${currentLeftPx - probeOffset}px`;
          const probeRect = el.getBoundingClientRect();
          el.style.left = prevLeft;
          if (Math.abs(probeRect.right - rect.right) > probeOffset / 2) {
            effectiveRight = Math.max(effectiveRight, rect.left + probeRect.width);
          }
          mutationObserver?.takeRecords();
        }
      }
      absRight = Math.max(absRight, effectiveRight + padRight);
      maxRight = Math.max(maxRight, effectiveRight + padRight);
    }
    if (hugHeight) {
      absBottom = Math.max(absBottom, rect.bottom + padBottom);
      maxBottom = Math.max(maxBottom, rect.bottom + padBottom);
    }
  }

  const targetMinWidth =
    hugWidth && absRight > rootRect.right + 0.5
      ? `${Math.ceil(absRight - rootRect.left)}px`
      : "";
  const targetMinHeight =
    hugHeight && absBottom > rootRect.bottom + 0.5
      ? `${Math.ceil(absBottom - rootRect.top)}px`
      : "";

  if (targetMinWidth !== rootEl.style.minWidth) {
    rootEl.style.minWidth = targetMinWidth;
  }
  if (targetMinHeight !== rootEl.style.minHeight) {
    rootEl.style.minHeight = targetMinHeight;
  }
  if (
    attrChanged ||
    prevMinWidth !== rootEl.style.minWidth ||
    prevMinHeight !== rootEl.style.minHeight
  ) {
    mutationObserver?.takeRecords();
  }

  return {
    width: Math.max(1, Math.round(maxRight - rootRect.left)),
    height: Math.max(1, Math.round(maxBottom - rootRect.top)),
  };
}
