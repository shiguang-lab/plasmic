/**
 * Studio's bundled scripts may run inside the canvas origin while worker assets
 * are emitted under studioOrigin. Keep the worker URL statically analyzable by
 * the bundler, and bootstrap cross-origin workers from a same-origin blob.
 */
export class StudioWorker {
  readonly worker: Worker;
  readonly release: () => void;

  constructor(url: URL, options: WorkerOptions = {}) {
    const bootstrap =
      url.origin === location.origin
        ? undefined
        : URL.createObjectURL(
            new Blob([`importScripts(${JSON.stringify(url.href)});`], {
              type: "application/javascript",
            }),
          );
    const release = () => {
      if (bootstrap) {
        URL.revokeObjectURL(bootstrap);
      }
    };
    this.release = release;
    try {
      this.worker = new Worker(
        bootstrap ?? url,
        bootstrap ? { ...options, type: "classic" } : options,
      );
    } catch (error) {
      release();
      throw error;
    }
  }
}
