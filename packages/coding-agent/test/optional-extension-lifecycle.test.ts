import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  runOptionalExtensionLifecycle,
  sweepOptionalExtensionCache,
} from "../src/core/optional-extension-lifecycle.ts";

const roots: string[] = [];

function setup(): { agentDir: string; cwd: string } {
  const root = join(
    tmpdir(),
    `sypi-optional-extension-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  roots.push(root);
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");
  mkdirSync(join(agentDir, "profiles"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  return { agentDir, cwd };
}

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("optional extension lifecycle", () => {
  it("surfaces profile-gated extensions before session_start", () => {
    const { agentDir, cwd } = setup();
    writeFileSync(join(agentDir, "state.json"), JSON.stringify({ activeProfile: "personal" }));
    writeFileSync(
      join(agentDir, "profiles", "personal.json"),
      JSON.stringify({ extensions: { enabled: [] } }),
    );
    const notifications: string[] = [];

    runOptionalExtensionLifecycle({
      agentDir,
      cwd,
      projectTrusted: false,
      disabledExtensionPaths: [join(cwd, "extensions", "sypi-web", "index.ts")],
      notify: (message) => notifications.push(message),
    });

    expect(notifications).toEqual([
      "extensions installed but not running: sypi-web - this profile's extension whitelist does not name them, update the active profile in Settings",
    ]);
  });

  it("evicts oldest cache files past the active profile's cache budget", () => {
    const { agentDir } = setup();
    const cache = join(agentDir, "sypi", "cache", "transpile");
    mkdirSync(cache, { recursive: true });
    const oldPath = join(cache, "old.js");
    const newPath = join(cache, "new.js");
    writeFileSync(oldPath, "x".repeat(700_000));
    writeFileSync(newPath, "x".repeat(700_000));
    utimesSync(oldPath, new Date(1_000), new Date(1_000));
    utimesSync(newPath, new Date(2_000), new Date(2_000));

    expect(sweepOptionalExtensionCache(agentDir, 1)).toEqual(["old.js"]);
    expect(existsSync(newPath)).toBe(true);
  });

  it("deduplicates cache sweeps for a newer lifecycle generation", () => {
    vi.useFakeTimers();
    const { agentDir, cwd } = setup();

    runOptionalExtensionLifecycle({
      agentDir,
      cwd,
      projectTrusted: false,
      disabledExtensionPaths: [],
    });
    runOptionalExtensionLifecycle({
      agentDir,
      cwd,
      projectTrusted: false,
      disabledExtensionPaths: [],
    });

    expect(vi.getTimerCount()).toBe(1);
    vi.runAllTimers();
    expect(vi.getTimerCount()).toBe(0);
  });
});
