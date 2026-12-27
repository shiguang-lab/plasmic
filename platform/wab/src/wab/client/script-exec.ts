/**
 * Executing a block of code by injecting a <script/> tag to the
 * argument window.
 */
export function scriptExec(window: Window, code: string) {
  const doc = window.document;
  const script = doc.createElement("script");
  script.text = code;
  let err: Error | undefined = undefined;
  const errorHandler = (error: ErrorEvent) => {
    err = error.error;
  };
  window.addEventListener("error", errorHandler);
  doc.head.appendChild(script);
  doc.head.removeChild(script);
  window.removeEventListener("error", errorHandler);
  if (err) {
    throw err;
  }
}

/**
 * Yields to the browser scheduler so Chromium can process queued user input
 * (clicks, panel collapses, scrolling) and paint updates between heavy canvas
 * initialization steps. Uses scheduler.yield() when available to avoid the
 * nested setTimeout(0) 4ms clamp.
 */
export function yieldToMain(): Promise<void> {
  const sched = (
    globalThis as typeof globalThis & {
      scheduler?: { yield?: () => Promise<void> };
    }
  ).scheduler;
  if (typeof sched?.yield === "function") {
    return sched.yield();
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const BLOB_SCRIPT_LOAD_FAILED = "BLOB_SCRIPT_LOAD_FAILED";

/**
 * Executes a script via a same-realm Blob URL so Chromium can parse and compile
 * large bundles off the main thread, falling back to inline scriptExec when
 * Blob URLs are unavailable or blocked by a host CSP.
 */
export async function scriptExecAsync(win: Window, code: string): Promise<void> {
  const doc = win.document;
  const realm = win as Window & typeof globalThis;
  if (
    !doc.head ||
    typeof realm.URL?.createObjectURL !== "function" ||
    typeof realm.Blob !== "function"
  ) {
    scriptExec(win, code);
    return;
  }
  const blobUrl = realm.URL.createObjectURL(
    new realm.Blob([code], { type: "text/javascript" }),
  );
  let hasRuntimeError = false;
  let runtimeError: unknown = undefined;
  const errorHandler = (error: ErrorEvent) => {
    if (error.filename === blobUrl) {
      hasRuntimeError = true;
      runtimeError = error.error ?? new Error(error.message);
    }
  };
  const script = doc.createElement("script");
  script.src = blobUrl;
  script.async = true;
  try {
    await new Promise<void>((resolve, reject) => {
      win.addEventListener("error", errorHandler);
      script.onload = () => resolve();
      script.onerror = () => reject(new Error(BLOB_SCRIPT_LOAD_FAILED));
      doc.head.appendChild(script);
    });
  } catch (err) {
    if (err instanceof Error && err.message === BLOB_SCRIPT_LOAD_FAILED) {
      if (win.document !== doc) {
        throw new Error("Target document changed while loading script");
      }
      scriptExec(win, code);
      return;
    }
    throw err;
  } finally {
    win.removeEventListener("error", errorHandler);
    script.onload = null;
    script.onerror = null;
    script.remove();
    realm.URL.revokeObjectURL(blobUrl);
  }
  if (hasRuntimeError) {
    throw runtimeError;
  }
}

const URL_SCRIPT_LOAD_FAILED = "URL_SCRIPT_LOAD_FAILED";

/**
 * Executes a script via a stable HTTP(S) URL so Chromium can share HTTP cache
 * and V8 compiled bytecode across iframes instead of recompiling ephemeral
 * Blob URLs per frame. Falls back to fetch + scriptExecAsync if the script tag
 * cannot load (e.g., strict custom-host CSP).
 */
export async function scriptExecUrl(
  win: Window,
  url: string,
  loadFallback?: () => Promise<string>,
): Promise<void> {
  const doc = win.document;
  if (!doc.head) {
    if (loadFallback) {
      await scriptExecAsync(win, await loadFallback());
      return;
    }
    throw new Error(`Target document has no head while loading ${url}`);
  }
  let hasRuntimeError = false;
  let runtimeError: unknown = undefined;
  const script = doc.createElement("script");
  script.src = url;
  script.async = true;
  script.crossOrigin = "anonymous";
  const resolvedUrl = script.src || url;
  const errorHandler = (error: ErrorEvent) => {
    if (error.filename === resolvedUrl || error.filename === url) {
      hasRuntimeError = true;
      runtimeError = error.error ?? new Error(error.message);
    }
  };
  const cleanup = () => {
    win.removeEventListener("error", errorHandler);
    script.onload = null;
    script.onerror = null;
    script.remove();
  };
  try {
    await new Promise<void>((resolve, reject) => {
      win.addEventListener("error", errorHandler);
      script.onload = () => resolve();
      script.onerror = () => reject(new Error(URL_SCRIPT_LOAD_FAILED));
      doc.head.appendChild(script);
    });
    if (win.document !== doc) {
      throw new Error("Target document changed while loading script");
    }
  } catch (err) {
    cleanup();
    if (
      loadFallback &&
      err instanceof Error &&
      err.message === URL_SCRIPT_LOAD_FAILED
    ) {
      if (win.document !== doc) {
        throw new Error("Target document changed while loading script");
      }
      const code = await loadFallback();
      if (win.document !== doc) {
        throw new Error("Target document changed while loading script");
      }
      await scriptExecAsync(win, code);
      return;
    }
    throw err;
  } finally {
    cleanup();
  }
  if (hasRuntimeError) {
    throw runtimeError;
  }
}
