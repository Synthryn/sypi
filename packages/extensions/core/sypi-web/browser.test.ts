import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ExtensionCommandContext } from "@synthryn/sypi-coding-agent/extension-api";
import { visibleWidth, type RenderContext, type RenderedRegion } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";

import { createHarness } from "../../../../test/harness.ts";
import {
  BROWSER_RUNTIMES,
  artifactFor,
  browserRuntimeDefinition,
  detectSystemRuntime,
  normalizeBrowserRuntimeChain,
  runtimePlatform,
  type BrowserArtifact,
} from "./browser-catalog.ts";
import { BrowserRuntimeManager, downloadPinnedArtifact } from "./browser-install.ts";
import { browserSpawnSpec } from "./browser-runtime.ts";
import { startBrowserProxy } from "./browser-proxy.ts";
import {
  browserFallbacksFromSettings,
  BrowserRuntimeBoard,
  registerBrowserSettings,
} from "./browser-settings.ts";
import { Crawl4aiManager } from "./crawl4ai.ts";
import type { PageResult } from "./content.ts";
import { resolvePublicTarget, type WebIo } from "./guard.ts";
import { tieredFetch } from "./tiered.ts";

function temporaryDirectory(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function pointerContext(regions: RenderedRegion[]): RenderContext {
  return {
    publish: (region) => regions.push(region),
    offset: (rows, columns = 0) => ({
      publish: (region) =>
        regions.push({ ...region, row: region.row + rows, column: region.column + columns }),
      offset: (nestedRows, nestedColumns = 0) =>
        pointerContext(regions).offset(rows + nestedRows, columns + nestedColumns),
    }),
  };
}

function smallArtifact(bytes: Uint8Array): BrowserArtifact {
  return {
    url: "https://storage.googleapis.com/sypi-browser-test/artifact",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    downloadBytes: bytes.byteLength,
    installedBytes: bytes.byteLength,
    archive: "raw",
    executable: "browser",
  };
}

describe("browser runtime catalog", () => {
  it("offers zero-download, managed, external, and security-blocked choices", () => {
    expect(BROWSER_RUNTIMES.map((runtime) => runtime.id)).toEqual([
      "system-chrome",
      "system-chromium",
      "system-edge",
      "system-brave",
      "system-vivaldi",
      "chrome-headless-shell",
      "lightpanda",
      "crawl4ai",
      "obscura",
    ]);
    expect(browserRuntimeDefinition("obscura").blockedReason).toContain("security blocked");
    expect(browserRuntimeDefinition("lightpanda")).toMatchObject({
      version: "0.3.3",
      experimental: true,
      license: "AGPL-3.0-only",
    });
    expect(browserRuntimeDefinition("chrome-headless-shell").version).toBe("152.0.7977.42");
  });

  it("pins every downloadable artifact to HTTPS, exact bytes, and SHA-256", () => {
    const contract = readFileSync(
      new URL("../../../../spec/browser-runtimes.md", import.meta.url),
      "utf8",
    );
    for (const runtime of BROWSER_RUNTIMES) {
      for (const artifact of Object.values(runtime.artifacts ?? {})) {
        expect(artifact.url).toMatch(/^https:\/\//u);
        expect(artifact.downloadBytes).toBeGreaterThan(1_000_000);
        expect(artifact.sha256).toMatch(/^[a-f0-9]{64}$/u);
        const artifactName = new URL(artifact.url).pathname.split("/").at(-1);
        expect(artifactName).toBeDefined();
        expect(contract).toContain(artifactName ?? "missing artifact name sentinel");
        expect(contract).toContain(String(artifact.downloadBytes));
        expect(contract).toContain(artifact.sha256);
      }
    }
    expect(artifactFor(browserRuntimeDefinition("chrome-headless-shell"), "linux-arm64")).toBe(
      undefined,
    );
    expect(artifactFor(browserRuntimeDefinition("lightpanda"), "win32-x64")).toBe(undefined);
  });

  it("normalizes the enabled order without unknowns or duplicates", () => {
    expect(
      normalizeBrowserRuntimeChain(["lightpanda", "unknown", "system-chrome", "lightpanda", 2]),
    ).toEqual(["lightpanda", "system-chrome"]);
    expect(browserFallbacksFromSettings({ browserFallbacks: ["system-edge"] })).toEqual([
      "system-edge",
    ]);
    expect(browserFallbacksFromSettings({ apiKey: "must-be-ignored" })).toEqual([]);
  });

  it("maps supported platforms and detects system browsers through injected boundaries", () => {
    expect(runtimePlatform("darwin", "arm64")).toBe("darwin-arm64");
    expect(runtimePlatform("linux", "x64")).toBe("linux-x64");
    expect(runtimePlatform("win32", "arm64")).toBeUndefined();
    expect(
      detectSystemRuntime("system-brave", {
        platform: "linux",
        env: { PATH: "/opt/browser:/usr/bin" },
        exists: (path) => path === "/opt/browser/brave-browser",
      }),
    ).toBe("/opt/browser/brave-browser");
  });
});

describe("browser artifact installer", () => {
  it("streams and verifies a pinned artifact before accepting it", async () => {
    const directory = temporaryDirectory("sypi-browser-download-");
    const destination = join(directory, "artifact");
    const bytes = new TextEncoder().encode("pinned browser bytes");
    const artifact = smallArtifact(bytes);
    const progress: string[] = [];
    try {
      await downloadPinnedArtifact(artifact, destination, {
        fetch: () =>
          Promise.resolve(
            new Response(bytes, {
              status: 200,
              headers: { "content-length": String(bytes.byteLength) },
            }),
          ),
        onProgress: (value) => progress.push(value.stage),
      });
      expect(readFileSync(destination)).toEqual(Buffer.from(bytes));
      expect(progress).toEqual(["download", "verify"]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects changed bytes and an unapproved redirect without following it", async () => {
    const directory = temporaryDirectory("sypi-browser-refusal-");
    const bytes = new TextEncoder().encode("expected");
    const artifact = smallArtifact(bytes);
    let calls = 0;
    try {
      await expect(
        downloadPinnedArtifact(artifact, join(directory, "bad-hash"), {
          fetch: () =>
            Promise.resolve(
              new Response(new TextEncoder().encode("altered!"), {
                status: 200,
                headers: { "content-length": String(bytes.byteLength) },
              }),
            ),
        }),
      ).rejects.toThrow("SHA-256 mismatch");
      await expect(
        downloadPinnedArtifact(artifact, join(directory, "redirect"), {
          fetch: () => {
            calls += 1;
            return Promise.resolve(
              new Response(null, {
                status: 302,
                headers: { location: "http://127.0.0.1/private" },
              }),
            );
          },
        }),
      ).rejects.toThrow("refused redirect");
      await expect(
        downloadPinnedArtifact(artifact, join(directory, "redirect-port"), {
          fetch: () => {
            calls += 1;
            return Promise.resolve(
              new Response(null, {
                status: 302,
                headers: {
                  location: "https://storage.googleapis.com:8443/sypi-browser-test/artifact",
                },
              }),
            );
          },
        }),
      ).rejects.toThrow("refused redirect");
      expect(calls).toBe(2);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("cancels before download and leaves no partial artifact", async () => {
    const directory = temporaryDirectory("sypi-browser-cancel-");
    const destination = join(directory, "cancelled");
    const bytes = new TextEncoder().encode("expected");
    const controller = new AbortController();
    controller.abort(new Error("stop"));
    try {
      await expect(
        downloadPinnedArtifact(smallArtifact(bytes), destination, {
          signal: controller.signal,
          fetch: () => Promise.reject(new Error("fetch must not run")),
        }),
      ).rejects.toThrow("stop");
      expect(existsSync(destination)).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("creates state only after install and removes only the selected managed version", async () => {
    const parent = temporaryDirectory("sypi-browser-manager-");
    const root = join(parent, "browsers");
    const manager = new BrowserRuntimeManager({
      root,
      platform: "linux-x64",
      download: async (_artifact, destination, options) => {
        writeFileSync(destination, "browser");
        options.onProgress?.({ stage: "verify", receivedBytes: 7, totalBytes: 7 });
      },
    });
    try {
      expect(manager.status("lightpanda").state).toBe("not-installed");
      expect(existsSync(root)).toBe(false);
      const installed = await manager.install("lightpanda");
      expect(existsSync(installed.executable)).toBe(true);
      expect(manager.status("lightpanda").state).toBe("ready");
      expect(
        JSON.parse(readFileSync(join(root, "lightpanda", "0.3.3", "ready.json"), "utf8")),
      ).toMatchObject({
        revision: 1,
        id: "lightpanda",
        version: "0.3.3",
      });
      expect(await manager.remove("lightpanda")).toBe(true);
      expect(manager.status("lightpanda").state).toBe("not-installed");
      await expect(manager.install("obscura")).rejects.toThrow("security blocked");
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});

describe("browser process boundary", () => {
  it("keeps Chromium sandboxing on and forces the guarded proxy", () => {
    const spec = browserSpawnSpec(
      "system-chrome",
      "https://example.com/",
      "http://127.0.0.1:3210",
      "/tmp/profile",
      {},
    );
    expect(spec.args).toContain("--proxy-server=http://127.0.0.1:3210");
    expect(spec.args).toContain("--proxy-bypass-list=<-loopback>");
    expect(spec.args.some((arg) => arg.startsWith("--user-agent=sypi-web"))).toBe(true);
    expect(spec.args).not.toContain("--no-sandbox");
  });

  it("disables Lightpanda telemetry and adds both network guards", () => {
    const spec = browserSpawnSpec(
      "lightpanda",
      "https://example.com/",
      "http://127.0.0.1:3210",
      "/unused",
      {},
    );
    expect(spec.environment["LIGHTPANDA_DISABLE_TELEMETRY"]).toBe("true");
    expect(spec.args).toContain("--block-private-networks");
    expect(spec.args).toContain("--http-proxy");
    expect(spec.args).toContain("--http-max-response-size");
  });

  it("does not pass provider credentials or ambient proxies to browser processes", () => {
    const spec = browserSpawnSpec(
      "system-chrome",
      "https://example.com/",
      "http://127.0.0.1:3210",
      "/tmp/profile",
      { PATH: "/usr/bin", ANTHROPIC_API_KEY: "secret", HTTPS_PROXY: "http://proxy.example" },
    );
    expect(spec.environment["PATH"]).toBe("/usr/bin");
    expect(spec.environment["ANTHROPIC_API_KEY"]).toBeUndefined();
    expect(spec.environment["HTTPS_PROXY"]).toBeUndefined();
  });
});

describe("browser network proxy", () => {
  it("refuses a private address before forwarding an absolute HTTP request", async () => {
    const proxy = await startBrowserProxy(() => Promise.resolve(["127.0.0.1"]));
    try {
      const address = new URL(proxy.url);
      const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const request = httpRequest({
          hostname: address.hostname,
          port: Number(address.port),
          method: "GET",
          path: "http://private.example/secret",
        });
        request.once("error", reject);
        request.once("response", (response) => {
          let body = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => {
            body += chunk;
          });
          response.once("end", () => resolve({ status: response.statusCode ?? 0, body }));
        });
        request.end();
      });
      expect(result.status).toBe(403);
      expect(result.body).toContain("loopback");
    } finally {
      await proxy.close();
    }
  });

  it("refuses a resolver result that is not an IP address", async () => {
    await expect(
      resolvePublicTarget(new URL("https://example.com/"), () => Promise.resolve(["not-an-ip"])),
    ).rejects.toThrow("invalid address");
  });
});

describe("browser fallback settings", () => {
  it("registers one direct Settings route and renders at twenty columns", () => {
    const harness = createHarness();
    const parent = temporaryDirectory("sypi-browser-board-");
    const bin = join(parent, "bin");
    const chrome = join(bin, "google-chrome-stable");
    mkdirSync(bin);
    writeFileSync(chrome, "browser", { flag: "w" });
    const manager = new BrowserRuntimeManager({
      root: join(parent, "state"),
      platform: "linux-x64",
      environment: { PATH: bin },
    });
    registerBrowserSettings(harness.pi, manager, () => false);
    const route = harness.settingsRoutes.get("extension-web-browser-runtimes") as
      | { currentValue(): string; content?: unknown }
      | undefined;
    expect(route?.currentValue()).toBe("plain HTTP only");
    expect(typeof route?.content).toBe("function");

    let closed = false;
    const board = new BrowserRuntimeBoard({
      ctx: harness.ctx as unknown as ExtensionCommandContext,
      foreground: (_color, text) => text,
      requestRender: () => undefined,
      close: () => {
        closed = true;
      },
      runtimes: manager,
      crawl4aiInstalled: () => false,
    });
    const lines = board.render(20);
    expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);

    const footerRegions: RenderedRegion[] = [];
    board.render(100, pointerContext(footerRegions));
    const footer = footerRegions.find((region) => region.id === "browser-runtime-actions");
    const primary = footerRegions.find((region) => region.id === "browser-runtime-action-primary");
    if (footer === undefined || primary === undefined) {
      throw new Error("test: browser action regions missing");
    }
    expect(footer.wheelOnly).toBe(true);
    footer.handlePointer({ kind: "activate", column: 99, row: footer.row });
    expect(harness.scopedSettings.get("web")?.["browserFallbacks"]).toBeUndefined();
    primary.handlePointer({ kind: "activate", column: primary.column, row: primary.row });
    expect(harness.scopedSettings.get("web")?.["browserFallbacks"]).toEqual(["system-chrome"]);
    board.handleInput(" ");
    expect(harness.scopedSettings.get("web")?.["browserFallbacks"]).toEqual([]);

    board.handleInput("\t");
    expect(board.cancelClaim.isActive()).toBe(true);
    expect(board.render(20).join("\n")).toContain("use an installed");
    board.cancelClaim.settle({ kind: "keyboard", data: "\u001b" });
    expect(board.cancelClaim.isActive()).toBe(false);
    board.handleInput("\r");
    expect(harness.scopedSettings.get("web")?.["browserFallbacks"]).toEqual(["system-chrome"]);
    board.handleInput(" ");
    expect(harness.scopedSettings.get("web")?.["browserFallbacks"]).toEqual([]);
    for (let index = 0; index < 5; index += 1) board.handleInput("\u001b[B");
    board.handleInput("\r");
    const confirmation = board.render(20).join("\n").replace(/\s+/gu, " ");
    expect(confirmation).toContain("Chrome Headless Shell 152.0.7977.42");
    expect(confirmation).toContain("License: BSD-3-Clause and component licenses");
    expect(confirmation).toContain("Download:");
    expect(confirmation).toContain("Install location:");
    expect(board.render(20).every((line) => visibleWidth(line) <= 20)).toBe(true);
    expect(board.cancelClaim.isActive()).toBe(true);
    board.cancelClaim.settle({ kind: "keyboard", data: "\u001b" });
    expect(board.cancelClaim.isActive()).toBe(false);

    board.setViewportRows(10);
    const regions: RenderedRegion[] = [];
    board.render(100, pointerContext(regions));
    const details = regions.find((region) => region.id === "browser-runtime-details");
    if (details === undefined) throw new Error("test: browser detail region missing");
    details.handlePointer({
      kind: "scroll",
      column: details.column,
      row: details.row,
      delta: 1,
    });
    expect(board.cancelClaim.isActive()).toBe(true);
    const listRow = regions.find((region) => region.id === "browser-runtime-chrome-headless-shell");
    if (listRow === undefined) throw new Error("test: browser list region missing");
    listRow.handlePointer({ kind: "hover", column: listRow.column, row: listRow.row });
    expect(board.cancelClaim.isActive()).toBe(false);

    board.handleInput("\u001b");
    expect(closed).toBe(true);
    rmSync(parent, { recursive: true, force: true });
  });
});

describe("ordered browser fallback", () => {
  it("advances after one runtime fails and returns the next rendered page", async () => {
    createHarness();
    const html = new TextEncoder().encode("<html><body><div id='app'></div></body></html>");
    const io: WebIo = {
      safeHttpGet: () =>
        Promise.resolve({
          url: "https://fallback.example/",
          status: 200,
          headers: new Headers({ "content-type": "text/html" }),
          body: html,
        }),
      transport: () => Promise.reject(new Error("unused transport")),
      resolve: () => Promise.resolve(["93.184.216.34"]),
    };
    const calls: string[] = [];
    const page: PageResult = {
      url: "https://fallback.example/",
      status: 200,
      contentType: "html",
      markdown: "# rendered",
      truncated: false,
      totalChars: 10,
    };
    const result = await tieredFetch(
      "https://fallback.example/",
      1_000,
      io,
      new Crawl4aiManager({ isInstalled: () => false }),
      undefined,
      [
        {
          id: "lightpanda",
          ready: true,
          fetch: () => {
            calls.push("lightpanda");
            return Promise.reject(new Error("unsupported page"));
          },
        },
        {
          id: "system-chrome",
          ready: true,
          fetch: () => {
            calls.push("system-chrome");
            return Promise.resolve(page);
          },
        },
      ],
    );
    expect(calls).toEqual(["lightpanda", "system-chrome"]);
    expect(result).toMatchObject({ backend: "system-chrome", escalated: true, page });
  });

  it("advances when a runtime returns an unresolved challenge page", async () => {
    createHarness();
    const html = new TextEncoder().encode("<html><body><div id='app'></div></body></html>");
    const io: WebIo = {
      safeHttpGet: () =>
        Promise.resolve({
          url: "https://challenge.example/",
          status: 200,
          headers: new Headers({ "content-type": "text/html" }),
          body: html,
        }),
      transport: () => Promise.reject(new Error("unused transport")),
      resolve: () => Promise.resolve(["93.184.216.34"]),
    };
    const blocked: PageResult = {
      url: "https://challenge.example/",
      status: 200,
      contentType: "html",
      markdown: "# Just a moment\n\nChecking your browser",
      truncated: false,
      totalChars: 30,
    };
    const rendered: PageResult = {
      ...blocked,
      markdown: "# article\n\nrendered content",
      totalChars: 16,
    };
    const calls: string[] = [];
    const result = await tieredFetch(
      "https://challenge.example/",
      1_000,
      io,
      new Crawl4aiManager({ isInstalled: () => false }),
      undefined,
      [
        {
          id: "lightpanda",
          ready: true,
          fetch: () => {
            calls.push("lightpanda");
            return Promise.resolve(blocked);
          },
        },
        {
          id: "system-chrome",
          ready: true,
          fetch: () => {
            calls.push("system-chrome");
            return Promise.resolve(rendered);
          },
        },
      ],
    );
    expect(calls).toEqual(["lightpanda", "system-chrome"]);
    expect(result).toMatchObject({ backend: "system-chrome", page: rendered });
  });
});
