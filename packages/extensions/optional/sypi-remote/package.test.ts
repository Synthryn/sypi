import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const temporaryRoots: string[] = [];

interface PackedPackage {
  readonly files: readonly { readonly path: string }[];
  readonly integrity: string;
}

function pack(): PackedPackage {
  const cache = mkdtempSync(join(tmpdir(), "sypi-remote-npm-"));
  temporaryRoots.push(cache);
  const output = execFileSync(
    "npm",
    ["pack", "--json", "--ignore-scripts", "--offline", "--pack-destination", cache],
    {
      cwd: PACKAGE_DIR,
      encoding: "utf8",
      env: { ...process.env, npm_config_cache: cache },
    },
  );
  const parsed: unknown = JSON.parse(output);
  if (!Array.isArray(parsed) || parsed.length !== 1)
    throw new Error("sypi-remote did not pack once");
  const report = parsed[0] as { readonly filename?: unknown; readonly files?: unknown };
  if (typeof report.filename !== "string" || !Array.isArray(report.files))
    throw new Error("sypi-remote reported an invalid package");
  return {
    files: report.files as readonly { readonly path: string }[],
    integrity: `sha512-${createHash("sha512")
      .update(gunzipSync(readFileSync(join(cache, report.filename))))
      .digest("base64")}`,
  };
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("sypi-remote package", () => {
  it("packs the runtime, official PWA, licenses, and catalog record", () => {
    const archive = pack();
    const paths = archive.files.map((file) => file.path).toSorted();
    expect(paths).toEqual(
      expect.arrayContaining([
        "LICENSE",
        "README.md",
        "THIRD-PARTY-NOTICES",
        "package.json",
        "runtime/index.js",
        "runtime/server.js",
        "web/index.html",
        "web/app.css",
        "web/app.js",
        "web/responsive.css",
        "web/responsive.js",
        "web/terminal.css",
        "web/terminal-island.js",
        "web/terminal-island.d.ts",
        "web/error-copy.js",
        "web/offline-queue.js",
        "web/push.js",
        "web/upload.css",
        "web/upload.js",
        "web/session-state.js",
        "web/session-picker.js",
        "web/model-picker.js",
        "web/transcript-window.js",
        "web/dynamic-style.js",
        "web/sw.js",
        "web/manifest.webmanifest",
        "web/icon.svg",
      ]),
    );
    expect(paths.some((path) => path.startsWith("src/"))).toBe(false);
    const manifest = JSON.parse(readFileSync(join(PACKAGE_DIR, "package.json"), "utf8")) as {
      readonly sypi?: { readonly extensionApi?: unknown };
    };
    const catalog = JSON.parse(
      readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
    ) as { readonly extensions: readonly Record<string, unknown>[] };
    const record = catalog.extensions.find((entry) => entry["name"] === "remote");
    expect(record).toBeDefined();
    if (record === undefined) throw new Error("sypi-remote is absent from the catalog");
    expect(record).toMatchObject({
      extension: "@synthryn/sypi-remote",
      extensionApi: ">=0.4 <0.5",
      official: true,
      core: false,
      requirements: [{ kind: "system-tool", name: "npm" }],
    });
    expect(record["source"]).toEqual({
      kind: "remote",
      spec: "npm:@synthryn/sypi-remote@0.5.0",
      integrity: archive.integrity,
    });
    expect(manifest.sypi?.extensionApi).toBe(record["extensionApi"]);
    expect(record["requirements"]).toEqual([{ kind: "system-tool", name: "npm" }]);
  });

  it("contains no public Tailscale mode in source, runtime, docs, or PWA", () => {
    const roots = ["src", "runtime", "web"];
    for (const root of roots) {
      const result = spawnSync("rg", ["-i", "funnel", root], {
        cwd: PACKAGE_DIR,
        encoding: "utf8",
      });
      expect(result.status).toBe(1);
      expect(result.stdout.trim()).toBe("");
    }
    expect(readFileSync(join(PACKAGE_DIR, "README.md"), "utf8")).toContain(
      "Tailscale Funnel and has no public-network mode",
    );
  });

  it("documents read-only Serve preflight and scoped rollback", () => {
    const readme = readFileSync(join(PACKAGE_DIR, "README.md"), "utf8");
    expect(readme).toContain("tailscale status --json");
    expect(readme).toContain("tailscale serve status --json");
    expect(readme).toContain("tailscale serve --https=443 --set-path /sypi off");
    expect(readme).toContain("Never use `tailscale serve reset`");
  });

  it("ships tappable mobile terminal keys and photo capture", () => {
    const application = readFileSync(join(PACKAGE_DIR, "web/app.js"), "utf8");
    const styles = readFileSync(join(PACKAGE_DIR, "web/app.css"), "utf8");
    const upload = readFileSync(join(PACKAGE_DIR, "web/upload.js"), "utf8");
    const uploadStyles = readFileSync(join(PACKAGE_DIR, "web/upload.css"), "utf8");
    expect(application).toContain("image/*");
    expect(application).toContain("SpeechSynthesisUtterance");
    expect(upload).toContain('photo: "image/*"');
    expect(upload).toContain('camera: "image/*"');
    expect(upload).toContain('addInput("camera", uploadAccept("camera", accepts), "environment")');
    expect(upload).toContain("async function resizedImage");
    expect(upload).toContain("maxPayloadBytes");
    expect(application).toContain("navigator.clipboard.writeText");
    expect(application).toContain("navigator.clipboard.readText");
    for (const key of ["ArrowLeft", "ArrowUp", "ArrowDown", "ArrowRight", "PageUp", "Backspace"]) {
      expect(application).toContain(key);
    }
    expect(uploadStyles).toContain(".sypi-upload-thumb");
    expect(styles).toContain("content-visibility");
    expect(styles).toContain("terminal-key");
    expect(styles).toMatch(/min-height:\s*44px/iu);
  });

  it("keeps a remote turn attributable until it has a terminal outcome", () => {
    const application = readFileSync(join(PACKAGE_DIR, "web/app.js"), "utf8");
    const sendState = readFileSync(join(PACKAGE_DIR, "web/send-state.js"), "utf8");
    const styles = readFileSync(join(PACKAGE_DIR, "web/app.css"), "utf8");
    expect(application).toContain("message.ended");
    expect(application).toContain("idempotencyKey");
    expect(application).toContain("notifyCompletedTurns");
    expect(sendState).toContain("const claimedUserKeys = new Set()");
    expect(sendState).toContain("const claimedAssistantKeys = new Set()");
    expect(application).toContain("set_thinking_level");
    expect(application).toContain("compact");
    expect(application).toContain("abort");
    expect(application).not.toContain("state.sendStates.clear()");
    expect(application).not.toContain('toast("Message sent")');
    expect(styles).toContain(".content");
    expect(styles).toContain(".composer");
  });

  it("uses a SyPi Remote mark, restrained brand palette, and automatic pairing", () => {
    const application = readFileSync(join(PACKAGE_DIR, "web/app.js"), "utf8");
    const icon = readFileSync(join(PACKAGE_DIR, "web/icon.svg"), "utf8");
    const index = readFileSync(join(PACKAGE_DIR, "web/index.html"), "utf8");
    const manifestSource = readFileSync(join(PACKAGE_DIR, "web/manifest.webmanifest"), "utf8");
    const publicMark = readFileSync(join(ROOT, "site/docs/assets/synthryn-mark.svg"), "utf8");
    const styles = readFileSync(join(PACKAGE_DIR, "web/app.css"), "utf8");
    const manifest = JSON.parse(manifestSource) as {
      readonly background_color: string;
      readonly display: string;
      readonly icons: readonly {
        readonly purpose: string;
        readonly sizes: string;
        readonly src: string;
        readonly type: string;
      }[];
      readonly name: string;
      readonly scope: string;
      readonly start_url: string;
      readonly theme_color: string;
    };
    expect(icon).toBe(publicMark);
    expect(index).toContain('<link rel="manifest" href="./manifest.webmanifest" />');
    expect(index).toContain('<link rel="icon" href="./icon.svg" type="image/svg+xml" />');
    expect(index).toContain("<title>SyPi</title>");
    for (const source of [icon, index, manifestSource])
      expect(source).not.toMatch(/#1e1b2e|#4ae8d5|\binter\b|\bpi\b|\bglyph\b/iu);
    expect(manifest).toMatchObject({
      background_color: "#f7f5f0",
      display: "standalone",
      name: "SyPi",
      scope: "./",
      start_url: "./",
      theme_color: "#4a4499",
    });
    expect(manifest.icons).toContainEqual({
      purpose: "any maskable",
      sizes: "any",
      src: "./icon.svg",
      type: "image/svg+xml",
    });
    expect(styles).toMatch(/--ink:\s*#1b1840/iu);
    expect(styles).toMatch(/--canvas:\s*#f7f5f0/iu);
    expect(styles).not.toMatch(/#1e1b2e|#4ae8d5|\bInter\b/iu);
    expect(application).toContain("Control SyPi from your browser");
    expect(application).toContain("Pair this browser");
    expect(application).toContain("x-sypi-device");
    expect(application).toContain("api/snapshot");
  });
});
