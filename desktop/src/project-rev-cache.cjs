const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

const MAX_META_BYTES = 16 * 1024;
const MAX_ENTRY_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_BYTES = 150 * 1024 * 1024;
const MAX_ENTRIES = 8;

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const isHex64 = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

/**
 * Disk-backed cache for serialized ProjectRevision.data strings only.
 * Auth, permissions, startup context, and dependency resource identities are
 * always fetched live from the server and verified against the entry fingerprint
 * and authenticated userId before any cached bytes are reused.
 */
class ProjectRevCache {
  constructor(directory, origin, { maxEntries = MAX_ENTRIES, maxEntryBytes = MAX_ENTRY_BYTES, maxTotalBytes = MAX_TOTAL_BYTES } = {}) {
    this.directory = directory;
    this.origin = origin;
    this.maxEntries = maxEntries;
    this.maxEntryBytes = maxEntryBytes;
    this.maxTotalBytes = maxTotalBytes;
    this.queue = Promise.resolve();
    this.lastUsed = 0;
    this.generation = 0;
    this.writeSeq = 0;
    this.pendingClears = 0;
  }

  enqueue(work) {
    const result = this.queue.then(work);
    this.queue = result.catch(() => {});
    return result;
  }

  fileFor(projectId, branchName) {
    const key = JSON.stringify([this.origin, projectId, branchName || "main"]);
    return path.join(this.directory, `${sha256(key)}.bin`);
  }

  async touch(file) {
    this.lastUsed = Math.max(Date.now(), this.lastUsed + 1);
    const seconds = this.lastUsed / 1000;
    await fs.utimes(file, seconds, seconds);
  }

  async read(projectId, branchName) {
    if (this.pendingClears > 0) {
      return undefined;
    }
    const gen = this.generation;
    const seq = this.writeSeq;
    const normalizedBranch = branchName || "main";
    const file = this.fileFor(projectId, normalizedBranch);
    try {
      const bytes = await fs.readFile(file);
      if (gen !== this.generation || this.pendingClears > 0) {
        return undefined;
      }
      const metaLen = bytes.length >= 4 ? bytes.readUInt32BE(0) : 0;
      if (!metaLen || metaLen > MAX_META_BYTES || metaLen > bytes.length - 4) {
        throw new Error("Invalid project cache header");
      }
      const meta = JSON.parse(bytes.subarray(4, 4 + metaLen).toString("utf8"));
      const body = bytes.subarray(4 + metaLen);
      if (
        meta?.origin !== this.origin ||
        meta?.projectId !== projectId ||
        meta?.branchName !== normalizedBranch ||
        typeof meta?.userId !== "string" || !meta.userId ||
        typeof meta?.revId !== "string" || !meta.revId ||
        typeof meta?.revision !== "number" ||
        !isHex64(meta?.fingerprint) ||
        !isHex64(meta?.digest) ||
        sha256(body) !== meta.digest
      ) {
        throw new Error("Invalid project cache entry");
      }
      if (gen !== this.generation || this.pendingClears > 0) {
        return undefined;
      }
      await this.touch(file).catch(() => {});
      if (gen !== this.generation || this.pendingClears > 0) {
        return undefined;
      }
      return {
        userId: meta.userId,
        projectId: meta.projectId,
        branchName: meta.branchName,
        revId: meta.revId,
        revision: meta.revision,
        fingerprint: meta.fingerprint,
        data: body.toString("utf8"),
      };
    } catch (error) {
      if (
        error?.code !== "ENOENT" &&
        error?.code !== "EBUSY" &&
        error?.code !== "EPERM"
      ) {
        await this.enqueue(async () => {
          if (gen === this.generation && seq === this.writeSeq) {
            await fs.rm(file, { force: true }).catch(() => {});
          }
        });
      }
      return undefined;
    }
  }

  write(entry, expectedGeneration = this.generation) {
    return this.enqueue(async () => {
      if (expectedGeneration !== this.generation) {
        return;
      }
      const normalizedBranch = entry.branchName || "main";
      if (
        !entry.projectId ||
        typeof entry.userId !== "string" || !entry.userId ||
        typeof entry.revId !== "string" || !entry.revId ||
        typeof entry.revision !== "number" ||
        !isHex64(entry.fingerprint) ||
        typeof entry.data !== "string"
      ) {
        return;
      }
      const body = Buffer.from(entry.data, "utf8");
      if (body.byteLength > this.maxEntryBytes) {
        return;
      }
      const meta = Buffer.from(JSON.stringify({
        origin: this.origin,
        userId: entry.userId,
        projectId: entry.projectId,
        branchName: normalizedBranch,
        revId: entry.revId,
        revision: entry.revision,
        fingerprint: entry.fingerprint,
        digest: sha256(body),
      }));
      if (meta.byteLength > MAX_META_BYTES || 4 + meta.byteLength + body.byteLength > this.maxEntryBytes) {
        return;
      }
      const file = this.fileFor(entry.projectId, normalizedBranch);
      const lenBuf = Buffer.alloc(4);
      lenBuf.writeUInt32BE(meta.byteLength);
      await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
      const tmp = `${file}.${randomUUID()}.tmp`;
      try {
        const handle = await fs.open(tmp, "w", 0o600);
        try {
          await handle.writeFile(lenBuf);
          await handle.writeFile(meta);
          await handle.writeFile(body);
        } finally {
          await handle.close();
        }
        if (expectedGeneration !== this.generation) {
          return;
        }
        await fs.rename(tmp, file);
        this.writeSeq++;
        if (expectedGeneration !== this.generation) {
          await fs.rm(file, { force: true }).catch(() => {});
          return;
        }
        await this.touch(file);
        await this.prune();
      } finally {
        await fs.rm(tmp, { force: true }).catch(() => {});
      }
    });
  }

  remove(projectId, branchName) {
    return this.enqueue(async () => {
      this.writeSeq++;
      await fs.rm(this.fileFor(projectId, branchName || "main"), { force: true }).catch(() => {});
    });
  }

  clear() {
    this.generation++;
    this.writeSeq++;
    this.pendingClears++;
    return this.enqueue(async () => {
      try {
        await fs.rm(this.directory, { recursive: true, force: true }).catch(() => {});
      } finally {
        this.pendingClears--;
      }
    });
  }

  async prune() {
    const names = await fs.readdir(this.directory).catch(() => []);
    const items = [];
    for (const name of names) {
      if (!name.endsWith(".bin")) continue;
      const full = path.join(this.directory, name);
      const stat = await fs.stat(full).catch(() => null);
      if (stat?.isFile()) items.push({ full, size: stat.size, mtimeMs: stat.mtimeMs });
    }
    items.sort((a, b) => b.mtimeMs - a.mtimeMs);
    let total = 0;
    for (let i = 0; i < items.length; i++) {
      const keep = i < this.maxEntries && total + items[i].size <= this.maxTotalBytes;
      if (keep) {
        total += items[i].size;
      } else {
        await fs.rm(items[i].full, { force: true }).catch(() => {});
      }
    }
  }
}

module.exports = { ProjectRevCache };
