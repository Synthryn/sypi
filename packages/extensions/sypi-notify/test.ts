import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../test/harness.ts";
import { DEFAULT_CONFIG, readNotifyConfig, resetNotifyConfigWarnings } from "./config.js";
import extension, { buildNotification, registerNotify } from "./index.js";
import { formatDuration, localNotifyCandidates, sanitizeLine } from "./platform.js";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));

describe("sypi-notify", () => {
  let harness: Harness;
  let previousPath: string | undefined;

  beforeEach(() => {
    harness = createHarness({ cwd: "/work/notify-project" });
    previousPath = process.env["PATH"];
    resetNotifyConfigWarnings();
  });

  afterEach(() => {
    if (previousPath === undefined) delete process.env["PATH"];
    else process.env["PATH"] = previousPath;
    delete process.env["SYPI_NOTIFY_SMOKE"];
    harness.cleanup();
  });

  it("reads only the host-resolved notify block", () => {
    expect(readNotifyConfig(harness.ctx)).toEqual(DEFAULT_CONFIG);
    harness.scopedSettings.set("notify", { enabled: false, minSeconds: 12 });

    expect(readNotifyConfig(harness.ctx)).toEqual({ enabled: false, minSeconds: 12 });
  });

  it("warns once for invalid settings without exposing profile state", () => {
    harness.scopedSettings.set("notify", { minSeconds: "soon", token: "not-read" });

    expect(readNotifyConfig(harness.ctx)).toEqual(DEFAULT_CONFIG);
    expect(readNotifyConfig(harness.ctx)).toEqual(DEFAULT_CONFIG);
    expect(harness.notifications).toEqual([
      {
        message: "notify setting minSeconds must be a finite number; using default",
        level: "warning",
      },
    ]);
  });

  it("uses shared host harness and an injected argv-only notifier", async () => {
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    let now = 0;
    registerNotify(harness.pi, {
      now: () => now,
      platform: "linux",
      environment: {},
      exec: async (command: string, args: readonly string[]) => {
        calls.push({ command, args });
        return { code: 0 };
      },
    });
    harness.scopedSettings.set("notify", { minSeconds: 30 });

    now = 1_000;
    await harness.emit("turn_start", { type: "turn_start", turnIndex: 1 });
    now = 31_000;
    await harness.emit("turn_end", { type: "turn_end", turnIndex: 1 });

    expect(calls).toEqual([
      { command: "notify-send", args: ["SyPi turn finished", "notify-project - 30s"] },
    ]);
  });

  it("runs a hermetic platform notifier through host execution", async () => {
    const bin = join(harness.home, "bin");
    const output = join(harness.home, "notify-args.json");
    const fake = join(bin, "notify-send");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      fake,
      '#!/usr/bin/env node\nconst { writeFileSync } = require("node:fs");\nwriteFileSync(process.env.SYPI_NOTIFY_SMOKE, JSON.stringify(process.argv.slice(2)));\n',
      "utf8",
    );
    chmodSync(fake, 0o755);
    process.env["PATH"] = `${bin}:${previousPath ?? ""}`;
    process.env["SYPI_NOTIFY_SMOKE"] = output;
    let now = 1_000;
    registerNotify(harness.pi, { now: () => now, platform: "linux", environment: {} });

    await harness.emit("turn_start", { type: "turn_start", turnIndex: 1 });
    now = 31_000;
    await harness.emit("turn_end", { type: "turn_end", turnIndex: 1 });

    expect(JSON.parse(readFileSync(output, "utf8"))).toEqual([
      "SyPi turn finished",
      "notify-project - 30s",
    ]);
  });

  it("keeps shell, keyring, and network access outside the package", async () => {
    const source = ["index.js", "config.js", "platform.js"]
      .map((file) => readFileSync(join(PACKAGE_DIR, file), "utf8"))
      .join("\n");

    expect(source).not.toContain("child_process");
    expect(source).not.toContain("keyring");
    expect(source).not.toContain("fetch(");
    expect(source).not.toContain("../../");

    await harness.load(extension);
    expect(harness.notifications).toEqual([]);
  });
});

describe("sypi-notify pure delivery", () => {
  it("sanitizes dynamic content and produces argv-only platform commands", () => {
    expect(sanitizeLine("project\nname")).toBe("project name");
    expect(formatDuration(65_000)).toBe("1m05s");
    expect(buildNotification("/work/name\nignored", 30_000, {}).title).toBe("SyPi turn finished");
    expect(localNotifyCandidates("linux", { title: "safe", body: "x; rm -rf /" })).toEqual([
      { command: "notify-send", args: ["safe", "x; rm -rf /"] },
    ]);
  });
});
