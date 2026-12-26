import {
  acceptsBrotli,
  sendJsonWithOptionalBrotli,
} from "@/wab/server/routes/brotli-json";
import { withDependencyModelResources } from "@/wab/server/routes/dependency-model-resources";
import type { Request, Response } from "express-serve-static-core";
import { brotliDecompressSync } from "node:zlib";

function makeResponse() {
  const headers = new Map<string, string | string[]>();
  const state: { sent?: unknown; json?: unknown } = {};
  const res = {
    headersSent: false,
    setHeader(name: string, value: string | string[]) {
      headers.set(name.toLowerCase(), value);
      return res;
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    json(body: unknown) {
      state.json = body;
      return res;
    },
    send(body: unknown) {
      state.sent = body;
      return res;
    },
    end() {
      return res;
    },
  } as unknown as Response;
  return { res, headers, state };
}

describe("brotli-json", () => {
  it("parses Accept-Encoding strictly including q=0 and wildcards", () => {
    expect(acceptsBrotli(undefined)).toBe(false);
    expect(acceptsBrotli("gzip, deflate")).toBe(false);
    expect(acceptsBrotli("gzip, br")).toBe(true);
    expect(acceptsBrotli("gzip, br;q=0.8")).toBe(true);
    expect(acceptsBrotli("br;q=0, gzip")).toBe(false);
    expect(acceptsBrotli("*, br;q=0")).toBe(false);
    expect(acceptsBrotli("*;q=0.5")).toBe(true);
    expect(acceptsBrotli(["gzip", "br;q=1.0"])).toBe(true);
  });

  it("compresses large GET JSON responses asynchronously with Brotli and round-trips identically", async () => {
    const payload = { rev: { id: "r1", data: "x".repeat(40_000) } };
    const req = { method: "GET", headers: { "accept-encoding": "gzip, br" } } as Request;
    const { res, headers, state } = makeResponse();
    headers.set("vary", "Origin");

    await sendJsonWithOptionalBrotli(req, res, payload, (body) => res.json(body));

    expect(state.json).toBeUndefined();
    expect(Buffer.isBuffer(state.sent)).toBe(true);
    expect(headers.get("content-encoding")).toBe("br");
    expect(headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(headers.get("vary")).toBe("Origin, Accept-Encoding");
    expect(Number(headers.get("content-length"))).toBe((state.sent as Buffer).byteLength);
    expect((state.sent as Buffer).byteLength).toBeLessThan(2_000);
    const decoded = JSON.parse(brotliDecompressSync(state.sent as Buffer).toString("utf8"));
    expect(decoded).toEqual(payload);
  });

  it("falls back to JSON without compression for small payloads, non-GET, or missing br", async () => {
    const small = { ok: true };
    const r1 = makeResponse();
    await sendJsonWithOptionalBrotli(
      { method: "GET", headers: { "accept-encoding": "br" } } as Request,
      r1.res,
      small,
      (body) => r1.res.json(body),
    );
    expect(r1.state.json).toBeUndefined();
    expect(Buffer.isBuffer(r1.state.sent)).toBe(true);
    expect(JSON.parse((r1.state.sent as Buffer).toString("utf8"))).toEqual(small);
    expect(r1.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(r1.headers.get("content-encoding")).toBeUndefined();
    expect(r1.headers.get("vary")).toBe("Accept-Encoding");

    const big = { data: "y".repeat(25_000) };
    const r2 = makeResponse();
    await sendJsonWithOptionalBrotli(
      { method: "GET", headers: { "accept-encoding": "gzip" } } as Request,
      r2.res,
      big,
      (body) => r2.res.json(body),
    );
    expect(r2.state.json).toEqual(big);
    expect(r2.headers.get("content-encoding")).toBeUndefined();

    const r3 = makeResponse();
    await sendJsonWithOptionalBrotli(
      { method: "POST", headers: { "accept-encoding": "br" } } as Request,
      r3.res,
      big,
      (body) => r3.res.json(body),
    );
    expect(r3.state.json).toEqual(big);
    expect(r3.headers.get("content-encoding")).toBeUndefined();

    const r4 = makeResponse();
    r4.headers.set("content-encoding", "gzip");
    await sendJsonWithOptionalBrotli(
      { method: "GET", headers: { "accept-encoding": "br" } } as Request,
      r4.res,
      big,
      (body) => r4.res.json(body),
    );
    expect(r4.state.json).toEqual(big);
    expect(r4.headers.get("content-encoding")).toBe("gzip");
  });

  it("integrates cleanly with withDependencyModelResources", async () => {
    const req = {
      method: "GET",
      headers: { "accept-encoding": "gzip, br" },
      con: { transaction: async (fn: (tx: object) => Promise<unknown>) => fn({}) },
    } as unknown as Request;
    const { res, headers, state } = makeResponse();
    const payload = { rev: { id: "r1", data: "z".repeat(30_000) }, depPkgs: [] };

    await withDependencyModelResources(async (_req, response) => {
      response.json(payload);
    })(req, res, (err) => {
      throw new Error(`Unexpected next(): ${err}`);
    });

    expect(headers.get("cache-control")).toBe("private, no-store");
    expect(headers.get("content-encoding")).toBe("br");
    expect(JSON.parse(brotliDecompressSync(state.sent as Buffer).toString("utf8"))).toEqual(payload);
  });
});
