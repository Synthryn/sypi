import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJson } from "./protocol.ts";

export const BODY_LIMIT = 8_000_000;
const WEB_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../web");

export class RequestBodyTooLargeError extends Error {
  constructor() {
    super("remote: request body exceeds 8 MB");
    this.name = "RequestBodyTooLargeError";
  }
}

export interface PublicHttpError {
  readonly status: 413 | 500;
  readonly message: string;
}

export function publicHttpError(error: unknown): PublicHttpError {
  return error instanceof RequestBodyTooLargeError
    ? { status: 413, message: error.message }
    : { status: 500, message: "remote: internal server error" };
}

const STATIC_FILES = new Map<string, string>([
  ["/", "index.html"],
  ["/index.html", "index.html"],
  ["/app.css", "app.css"],
  ["/terminal.css", "terminal.css"],
  ["/app.js", "app.js"],
  ["/terminal-island.js", "terminal-island.js"],
  ["/offline-queue.js", "offline-queue.js"],
  ["/send-state.js", "send-state.js"],
  ["/session-state.js", "session-state.js"],
  ["/session-picker.js", "session-picker.js"],
  ["/model-picker.js", "model-picker.js"],
  ["/transcript-window.js", "transcript-window.js"],
  ["/dynamic-style.js", "dynamic-style.js"],
  ["/extensions.css", "extensions.css"],
  ["/extensions.js", "extensions.js"],
  ["/content.css", "content.css"],
  ["/content.js", "content.js"],
  ["/diff.css", "diff.css"],
  ["/diff.js", "diff.js"],
  ["/actions.css", "actions.css"],
  ["/actions.js", "actions.js"],
  ["/preferences.css", "preferences.css"],
  ["/preferences.js", "preferences.js"],
  ["/push.js", "push.js"],
  ["/upload.css", "upload.css"],
  ["/upload.js", "upload.js"],
  ["/error-copy.js", "error-copy.js"],
  ["/runs.css", "runs.css"],
  ["/runs.js", "runs.js"],
  ["/onboarding.css", "onboarding.css"],
  ["/onboarding.js", "onboarding.js"],
  ["/install.js", "install.js"],
  ["/icon-192.png", "icon-192.png"],
  ["/icon-512.png", "icon-512.png"],
  ["/sw.js", "sw.js"],
  ["/manifest.webmanifest", "manifest.webmanifest"],
  ["/icon.svg", "icon.svg"],
]);

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function readBody(request: IncomingMessage): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const contentLength = request.headers["content-length"];
    if (
      typeof contentLength === "string" &&
      /^\d+$/u.test(contentLength) &&
      Number(contentLength) > BODY_LIMIT
    ) {
      request.resume();
      reject(new RequestBodyTooLargeError());
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let exceeded = false;
    request.on("data", (chunk: Buffer) => {
      if (exceeded) return;
      size += chunk.byteLength;
      if (size > BODY_LIMIT) {
        exceeded = true;
        chunks.length = 0;
        reject(new RequestBodyTooLargeError());
        return;
      }
      chunks.push(chunk);
    });
    request.once("end", () => {
      if (!exceeded) resolve(Buffer.concat(chunks, size));
    });
    request.once("error", (error: Error) => {
      if (!exceeded) reject(error);
    });
  });
}

export function json(response: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  response.writeHead(status, {
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(data),
    "content-type": "application/json; charset=utf-8",
  });
  response.end(data);
}

export function parseRequestJson(
  body: Uint8Array,
  response: ServerResponse,
  error: string,
): unknown {
  try {
    return parseJson(body);
  } catch {
    json(response, 400, { error });
    return undefined;
  }
}

export function routePath(request: IncomingMessage): string {
  return request.url ?? "/";
}

export function urlFor(request: IncomingMessage): URL {
  return new URL(routePath(request), "http://127.0.0.1");
}

export function applicationPath(pathname: string): string {
  if (pathname === "/sypi" || pathname === "/sypi/") return "/";
  return pathname.startsWith("/sypi/") ? pathname.slice("/sypi".length) : pathname;
}

export function signedRoutePath(request: IncomingMessage): string {
  const url = urlFor(request);
  return `${applicationPath(url.pathname)}${url.search}`;
}

function mime(path: string): string {
  switch (extname(path)) {
    case ".css":
      return "text/css; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".webmanifest":
      return "application/manifest+json; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    default:
      return "text/html; charset=utf-8";
  }
}

export function staticFile(pathname: string): string | undefined {
  return STATIC_FILES.get(pathname);
}

export function serveStaticFile(file: string, response: ServerResponse): void {
  const data = readFileSync(join(WEB_ROOT, file));
  response.writeHead(200, {
    "cache-control": "no-cache",
    "content-length": data.byteLength,
    "content-security-policy":
      "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self'; style-src-elem 'self'; style-src-attr 'none'; script-src 'self'; worker-src 'self'; manifest-src 'self'",
    "content-type": mime(file),
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
  });
  response.end(data);
}
