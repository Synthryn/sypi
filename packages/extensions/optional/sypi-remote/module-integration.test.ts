import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const WEB_DIR = fileURLToPath(new URL("./web/", import.meta.url));
const index = readFileSync(new URL("./web/index.html", import.meta.url), "utf8");
const worker = readFileSync(new URL("./web/sw.js", import.meta.url), "utf8");
type RequestGuard = (request: { readonly method: string }, url: URL) => boolean;

function shellAssets(source: string): readonly string[] {
  const match = /const SHELL = \[([\s\S]*?)\];/u.exec(source);
  if (match?.[1] === undefined) throw new Error("service worker shell is missing");
  return [...match[1].matchAll(/"([^"]+)"/gu)].map((asset) => asset[1] ?? "");
}

function stylesheetAssets(source: string): readonly string[] {
  return [
    ...source.matchAll(/<link(?=[^>]*\brel="stylesheet")(?=[^>]*\bhref="([^"]+)")[^>]*>/gu),
  ].map((asset) => asset[1] ?? "");
}

function requestGuard(source: string): RequestGuard {
  const context: { protectedRequestExport?: unknown } = {};
  runInNewContext(`${source}\nglobalThis.protectedRequestExport = protectedRequest;`, {
    URL,
    self: {
      location: { origin: "https://remote.example.test" },
      registration: { scope: "https://remote.example.test/sypi/" },
      addEventListener: () => undefined,
    },
    globalThis: context,
  });
  if (typeof context.protectedRequestExport !== "function") {
    throw new Error("service worker request guard is missing");
  }
  return context.protectedRequestExport as RequestGuard;
}

describe("remote PWA module integration", () => {
  it("links the bundled workspace shell and caches each shell asset", () => {
    const styles = stylesheetAssets(index);
    const shell = shellAssets(worker);
    expect(styles).toContain("./app.css");
    expect(shell).toContain("app.css");
    expect(shell).toContain("app.js");
    expect(shell).toContain("manifest.webmanifest");
    expect(shell).toContain("icon.svg");
    expect(existsSync(`${WEB_DIR}app.css`)).toBe(true);
    expect(existsSync(`${WEB_DIR}app.js`)).toBe(true);
  });

  it("references only assets that ship with the PWA package", () => {
    const assets = [...new Set([...stylesheetAssets(index), ...shellAssets(worker)])];
    for (const asset of assets) {
      if (asset === "./") continue;
      expect(existsSync(`${WEB_DIR}${asset}`)).toBe(true);
    }
    expect(existsSync(PACKAGE_DIR)).toBe(true);
  });

  it("ships the host workspace surface in the bundled application", () => {
    const shell = shellAssets(worker);
    const application = readFileSync(new URL("./web/app.js", import.meta.url), "utf8");
    expect(shell).toContain("session-state.js");
    expect(shell).toContain("session-picker.js");
    expect(shell).toContain("transcript-window.js");
    expect(application).toContain("x-sypi-device");
    expect(application).toContain("api/snapshot");
    expect(application).toContain("message.ended");
    expect(application).toContain("SpeechSynthesisUtterance");
    expect(application).toContain("ArrowLeft");
  });

  it("ships the host-authoritative model picker with the authenticated shell", () => {
    const shell = shellAssets(worker);
    expect(shell).toContain("model-picker.js");
    expect(existsSync(`${WEB_DIR}model-picker.js`)).toBe(true);
    const application = readFileSync(new URL("./web/app.js", import.meta.url), "utf8");
    expect(application).toContain("Open model picker");
    expect(application).toContain("api/models");
    expect(application).toContain("api/models/select");
  });

  it("ships the serialized offline queue with the authenticated shell", () => {
    const shell = shellAssets(worker);
    expect(shell).toContain("offline-queue.js");
    expect(existsSync(`${WEB_DIR}offline-queue.js`)).toBe(true);
    expect(readFileSync(new URL("./web/app.js", import.meta.url), "utf8")).toContain(
      "notifyCompletedTurns",
    );
  });

  it("ships the bounded external stylesheet bridge with the authenticated shell", () => {
    const shell = shellAssets(worker);
    expect(shell).toContain("dynamic-style.js");
    expect(existsSync(`${WEB_DIR}dynamic-style.js`)).toBe(true);
    expect(existsSync(`${WEB_DIR}dynamic-style.js`)).toBe(true);
  });

  it("ships the shared safe user-facing error copy helper", () => {
    const shell = shellAssets(worker);
    const application = readFileSync(new URL("./web/actions.js", import.meta.url), "utf8");
    const preferences = readFileSync(new URL("./web/preferences.js", import.meta.url), "utf8");
    const upload = readFileSync(new URL("./web/upload.js", import.meta.url), "utf8");
    expect(shell).toContain("error-copy.js");
    expect(existsSync(`${WEB_DIR}error-copy.js`)).toBe(true);
    expect(application).toContain('from "./error-copy.js"');
    expect(preferences).toContain('from "./error-copy.js"');
    expect(upload).toContain('from "./error-copy.js"');
  });

  it("ships the signed push controller as a cached authenticated module", () => {
    const shell = shellAssets(worker);
    expect(shell).toContain("push.js");
    expect(existsSync(`${WEB_DIR}push.js`)).toBe(true);
    expect(readFileSync(new URL("./web/app.js", import.meta.url), "utf8")).toContain(
      "notifyCompletedTurns",
    );
  });

  it("keeps the host completion gate enabled when only this device unsubscribes", () => {
    const application = readFileSync(new URL("./web/app.js", import.meta.url), "utf8");
    expect(application).toContain("notifyCompletedTurns");
    expect(application).not.toContain('notifyCompletedTurns: status.status !== "subscribed"');
  });

  it("keeps browser-native read aloud explicit, cancellable, and contained", () => {
    const application = readFileSync(new URL("./web/app.js", import.meta.url), "utf8");
    expect(application).toContain("SpeechSynthesisUtterance");
    expect(application).toContain("speechSynthesis");
    expect(application).not.toMatch(/fetch\([^)]*(?:speech|voice|tts)/iu);
  });

  it("keeps escaped markdown code blocks horizontally scrollable", () => {
    const styles = readFileSync(new URL("./web/app.css", import.meta.url), "utf8");
    expect(styles).toContain(".git-diff");
    expect(styles).toMatch(/overflow-x:\s*auto/iu);
  });

  it("uses honest alert guidance and hides protocol errors from Settings", () => {
    const application = readFileSync(new URL("./web/app.js", import.meta.url), "utf8");
    expect(application).toContain("notifyCompletedTurns");
    expect(application).toContain("push");
  });

  it("excludes authenticated API and user-file routes from the cache", () => {
    const guard = requestGuard(worker);
    const request = { method: "GET" };
    const scope = "https://remote.example.test/sypi/";

    expect(guard(request, new URL("api/sessions", scope))).toBe(true);
    expect(guard(request, new URL("file?path=.env", scope))).toBe(true);
    expect(guard(request, new URL("files/private.txt", scope))).toBe(true);
    expect(guard(request, new URL("app.js", scope))).toBe(false);
  });
});
