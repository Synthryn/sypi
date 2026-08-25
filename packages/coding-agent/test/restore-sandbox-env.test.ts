import type * as fs from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const readFileSync = vi.fn<typeof fs.readFileSync>();
const realFs = vi.hoisted(() => ({
  readFileSync: undefined as typeof fs.readFileSync | undefined,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  realFs.readFileSync = actual.readFileSync;
  return {
    ...actual,
    readFileSync,
  };
});

async function loadRestoreSandboxEnv(): Promise<{ restoreSandboxEnv: () => void }> {
  return import("../src/bun/restore-sandbox-env.ts");
}

describe("restoreSandboxEnv", () => {
  beforeEach(() => {
    vi.resetModules();
    // Default to the real reader so unrelated readers under the partial
    // node:fs mock (e.g. the afterEach harness barrel reading package.json)
    // keep working; tests override with mockReturnValueOnce.
    readFileSync.mockImplementation((...args) => {
      if (!realFs.readFileSync) throw new Error("node:fs readFileSync mock not wired");
      return realFs.readFileSync(...args);
    });
  });

  it("does nothing when not running under bun", async () => {
    const { restoreSandboxEnv } = await loadRestoreSandboxEnv();
    const originalVersions = Object.getOwnPropertyDescriptor(process, "versions");
    Object.defineProperty(process, "versions", {
      value: { node: "20.0.0" },
    });
    const envBefore = { ...process.env };

    restoreSandboxEnv();

    expect(process.env).toEqual(envBefore);

    if (originalVersions) {
      Object.defineProperty(process, "versions", originalVersions);
    }
  });

  it("does nothing when process.env already has entries", async () => {
    const { restoreSandboxEnv } = await loadRestoreSandboxEnv();
    const originalVersions = Object.getOwnPropertyDescriptor(process, "versions");
    Object.defineProperty(process, "versions", {
      value: { bun: "1.2.0", node: "20.0.0" },
    });
    process.env.RESTORE_SANDBOX_ENV_TEST = "1";
    const envBefore = { ...process.env };

    restoreSandboxEnv();

    expect(process.env).toEqual(envBefore);
    delete process.env.RESTORE_SANDBOX_ENV_TEST;

    if (originalVersions) {
      Object.defineProperty(process, "versions", originalVersions);
    }
  });

  it("restores environment from /proc/self/environ when bun env is empty", async () => {
    const { restoreSandboxEnv } = await loadRestoreSandboxEnv();
    const originalVersions = Object.getOwnPropertyDescriptor(process, "versions");
    Object.defineProperty(process, "versions", {
      value: { bun: "1.2.0", node: "20.0.0" },
    });

    // Clear env to simulate the bun sandbox bug.
    const envBackup = { ...process.env };
    for (const key of Object.keys(process.env)) {
      Reflect.deleteProperty(process.env, key);
    }

    readFileSync.mockReturnValueOnce("FOO=bar\0BAZ=qux\0");

    restoreSandboxEnv();

    expect(readFileSync).toHaveBeenCalledWith("/proc/self/environ", "utf-8");
    expect(process.env.FOO).toBe("bar");
    expect(process.env.BAZ).toBe("qux");

    // Restore.
    for (const key of Object.keys(process.env)) {
      Reflect.deleteProperty(process.env, key);
    }
    Object.assign(process.env, envBackup);

    if (originalVersions) {
      Object.defineProperty(process, "versions", originalVersions);
    }
  });
});
