import type { Request, Response } from "express-serve-static-core";
import { promisify } from "node:util";
import { brotliCompress as brotliCompressCallback, constants as zlibConstants } from "node:zlib";

const brotliCompress = promisify(brotliCompressCallback);

export const MIN_BROTLI_BYTES = 16 * 1024;
export const BROTLI_JSON_QUALITY = 5;
const MAX_CONCURRENT_BROTLI = 2;
let activeBrotliCompressions = 0;

/** Parses Accept-Encoding strictly, honoring explicit q=0 opt-outs. */
export function acceptsBrotli(header: string | string[] | undefined): boolean {
  if (!header) {
    return false;
  }
  const value = Array.isArray(header) ? header.join(",") : header;
  let brQuality: number | undefined;
  let wildcardQuality: number | undefined;
  for (const part of value.split(",")) {
    const [rawName, ...params] = part.trim().split(";");
    const name = rawName.trim().toLowerCase();
    if (!name) {
      continue;
    }
    let quality = 1;
    for (const param of params) {
      const [k, v] = param.trim().split("=");
      if (k?.trim().toLowerCase() === "q") {
        const parsed = Number(v?.trim());
        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
          quality = parsed;
        } else {
          quality = 0;
        }
      }
    }
    if (name === "br") {
      brQuality = quality;
    } else if (name === "*") {
      wildcardQuality = quality;
    }
  }
  if (brQuality !== undefined) {
    return brQuality > 0;
  }
  return wildcardQuality !== undefined && wildcardQuality > 0;
}

function appendVary(res: Response, value: string) {
  const existing = res.getHeader?.("Vary");
  if (!existing) {
    res.setHeader("Vary", value);
    return;
  }
  const parts = (Array.isArray(existing) ? existing.join(",") : String(existing))
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (!parts.some((item) => item.toLowerCase() === value.toLowerCase())) {
    parts.push(value);
    res.setHeader("Vary", parts.join(", "));
  }
}

function isResponseClosed(res: Response): boolean {
  return !!(res.headersSent || (res as any).writableEnded || (res as any).destroyed);
}

/**
 * Sends a pre-serialized UTF-8 JSON string/Buffer, compressing with async Brotli
 * when large enough and within the concurrency budget (falling back cleanly to
 * uncompressed JSON so upstream nginx gzip handles bursts without saturating libuv).
 */
export async function sendRawJsonWithOptionalBrotli(
  req: Request,
  res: Response,
  rawJson: string | Buffer,
  options: { minBytes?: number; quality?: number } = {},
): Promise<Response> {
  const minBytes = options.minBytes ?? MIN_BROTLI_BYTES;
  const quality = options.quality ?? BROTLI_JSON_QUALITY;
  const raw = Buffer.isBuffer(rawJson) ? rawJson : Buffer.from(rawJson, "utf8");
  const existingEncoding = res.getHeader?.("Content-Encoding");
  if (
    req.method !== "GET" ||
    isResponseClosed(res) ||
    existingEncoding ||
    !acceptsBrotli(req.headers?.["accept-encoding"]) ||
    raw.byteLength < minBytes ||
    activeBrotliCompressions >= MAX_CONCURRENT_BROTLI
  ) {
    if (!isResponseClosed(res)) {
      if (req.method === "GET") {
        appendVary(res, "Accept-Encoding");
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Content-Length", String(raw.byteLength));
      return res.send(raw);
    }
    return res;
  }

  activeBrotliCompressions++;
  let compressed: Buffer;
  try {
    compressed = await brotliCompress(raw, {
      params: {
        [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
        [zlibConstants.BROTLI_PARAM_QUALITY]: quality,
        [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
      },
    });
  } finally {
    activeBrotliCompressions--;
  }

  if (isResponseClosed(res)) {
    return res;
  }
  appendVary(res, "Accept-Encoding");
  if (compressed.byteLength >= raw.byteLength) {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Length", String(raw.byteLength));
    return res.send(raw);
  }
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Encoding", "br");
  res.setHeader("Content-Length", String(compressed.byteLength));
  return res.send(compressed);
}

/**
 * Compresses large GET JSON payloads asynchronously with Brotli on the origin
 * so delivery stays compressed with br regardless of upstream nginx/Caddy/Cloudflare
 * gzip settings or dynamic size thresholds.
 */
export async function sendJsonWithOptionalBrotli(
  req: Request,
  res: Response,
  payload: unknown,
  fallbackJson: (body: unknown) => Response,
  options: { minBytes?: number; quality?: number } = {},
): Promise<Response> {
  const existingEncoding = res.getHeader?.("Content-Encoding");
  if (
    req.method !== "GET" ||
    isResponseClosed(res) ||
    existingEncoding ||
    !acceptsBrotli(req.headers?.["accept-encoding"]) ||
    typeof res.send !== "function"
  ) {
    if (req.method === "GET" && !isResponseClosed(res)) {
      appendVary(res, "Accept-Encoding");
    }
    return fallbackJson(payload);
  }
  const replacer = req.app?.get?.("json replacer");
  const spaces = req.app?.get?.("json spaces");
  const json = JSON.stringify(payload, replacer, spaces);
  if (typeof json !== "string") {
    return fallbackJson(payload);
  }
  return sendRawJsonWithOptionalBrotli(req, res, json, options);
}
