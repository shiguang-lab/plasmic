const os = require("node:os");
const path = require("node:path");
const { ComponentEmbedding, MODEL } = require("./component-embedding.cjs");

let sharedInstance = null;

function getVectorCacheDirectory() {
  return (
    process.env.COMPONENT_VECTOR_CACHE ||
    path.join(os.homedir(), ".cache/plasmic/component-vectors")
  );
}

function getSharedComponentEmbedding() {
  if (!sharedInstance) {
    const model = new ComponentEmbedding(
      process.env.COMPONENT_MODEL_DIRECTORY || "/opt/plasmic-component-search",
    );
    let queue = Promise.resolve();
    sharedInstance = {
      signature: MODEL.signature,
      directory: model.directory,
      encode(text, options = {}) {
        const job = queue.then(() => {
          options.signal?.throwIfAborted?.();
          return model.encode(text, options);
        });
        queue = job.catch(() => {});
        return job;
      },
      close() {
        return model.close?.();
      },
    };
  }
  return sharedInstance;
}

module.exports = {
  getSharedComponentEmbedding,
  getVectorCacheDirectory,
};
