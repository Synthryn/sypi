import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BODY_LIMIT,
  publicHttpError,
  readBody,
  RequestBodyTooLargeError,
  serveStaticFile,
  staticFile,
} from "./src/http.ts";

const WEB_DIR = fileURLToPath(new URL("./web/", import.meta.url));
const SERVICE_WORKER = readFileSync(new URL("./web/sw.js", import.meta.url), "utf8");

function shellAssets(source: string): readonly string[] {
  const match = /const SHELL = \[([\s\S]*?)\];/u.exec(source);
  if (match?.[1] === undefined) throw new Error("service worker shell is missing");
  return [...match[1].matchAll(/"([^"]+)"/gu)].map((asset) => asset[1] ?? "");
}

class ResponseHarness {
  status = 0;
  headers: Record<string, string | number> = {};
  body: Uint8Array | undefined;

  writeHead(status: number, headers: Record<string, string | number>): this {
    this.status = status;
    this.headers = headers;
    return this;
  }

  end(body?: Uint8Array): this {
    this.body = body;
    return this;
  }
}

function bodyRequest(
  chunks: readonly Uint8Array[],
  headers: Record<string, string> = {},
): IncomingMessage {
  const stream = Readable.from(chunks);
  return Object.assign(stream, { headers }) as unknown as IncomingMessage;
}

describe("remote HTTP static assets", () => {
  it("rejects declared and streamed body overflow with a public 413 response", async () => {
    const declared = readBody(bodyRequest([], { "content-length": String(BODY_LIMIT + 1) }));
    const streamed = readBody(bodyRequest([Buffer.alloc(BODY_LIMIT), Buffer.from("overflow")]));

    await expect(declared).rejects.toBeInstanceOf(RequestBodyTooLargeError);
    await expect(streamed).rejects.toBeInstanceOf(RequestBodyTooLargeError);
    expect(publicHttpError(new RequestBodyTooLargeError())).toEqual({
      status: 413,
      message: "remote: request body exceeds 8 MB",
    });
  });

  it("does not expose unexpected server error details", () => {
    const failure = publicHttpError(new Error("/private/project/.env: permission denied"));

    expect(failure).toEqual({ status: 500, message: "remote: internal server error" });
    expect(failure.message).not.toContain(".env");
  });

  it("maps every precached shell asset to a shipped file", () => {
    for (const asset of shellAssets(SERVICE_WORKER)) {
      const pathname = asset === "./" ? "/" : `/${asset}`;
      const file = staticFile(pathname);
      expect(file, pathname).toBe(asset === "./" ? "index.html" : asset);
      if (file === undefined) continue;
      expect(existsSync(join(WEB_DIR, file))).toBe(true);
    }
  });

  it("serves install assets with their safe MIME and revalidation policy", () => {
    const cases = [
      {
        cacheControl: "no-cache",
        contentType: "text/javascript; charset=utf-8",
        file: "error-copy.js",
      },
      {
        cacheControl: "no-cache",
        contentType: "text/javascript; charset=utf-8",
        file: "model-picker.js",
      },
      {
        cacheControl: "no-cache",
        contentType: "text/javascript; charset=utf-8",
        file: "install.js",
      },
      {
        cacheControl: "no-cache",
        contentType: "text/javascript; charset=utf-8",
        file: "push.js",
      },
      {
        cacheControl: "no-cache",
        contentType: "image/png",
        file: "icon-192.png",
      },
      {
        cacheControl: "no-cache",
        contentType: "image/png",
        file: "icon-512.png",
      },
    ] as const;

    for (const expected of cases) {
      const response = new ResponseHarness();
      serveStaticFile(expected.file, response as unknown as ServerResponse);
      expect(response.status).toBe(200);
      expect(response.headers["cache-control"]).toBe(expected.cacheControl);
      expect(response.headers["content-type"]).toBe(expected.contentType);
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.body?.byteLength).toBeGreaterThan(0);
    }
  });

  it("revalidates every mutable shell asset and does not map protected paths", () => {
    for (const file of [
      "index.html",
      "sw.js",
      "app.js",
      "model-picker.js",
      "app.css",
      "install.js",
      "push.js",
      "manifest.webmanifest",
      "icon-192.png",
      "icon-512.png",
    ] as const) {
      const response = new ResponseHarness();
      serveStaticFile(file, response as unknown as ServerResponse);
      expect(response.headers["cache-control"]).toBe("no-cache");
    }

    for (const pathname of [
      "/api/sessions",
      "/file?path=.env",
      "/files/private.txt",
      "/../src/http.ts",
      "/constructor",
      "/__proto__",
      "/app.js?pair=secret",
    ]) {
      expect(staticFile(pathname), pathname).toBeUndefined();
    }
  });

  it("keeps styles external and disallows inline styles and scripts", () => {
    const response = new ResponseHarness();
    serveStaticFile("index.html", response as unknown as ServerResponse);
    expect(response.headers["content-security-policy"]).toBe(
      "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self'; style-src-elem 'self'; style-src-attr 'none'; script-src 'self'; worker-src 'self'; manifest-src 'self'",
    );
  });
});
