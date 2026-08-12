import { existsSync, readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { serveStaticFile, staticFile } from "./src/http.ts";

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

describe("remote HTTP static assets", () => {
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
