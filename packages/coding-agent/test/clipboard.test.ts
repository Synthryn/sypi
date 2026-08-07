import { execSync, spawn } from "node:child_process";
import { platform } from "node:os";
import type * as NodeChildProcess from "node:child_process";
import type * as NodeOs from "node:os";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => {
  return {
    clipboard: {
      getText: vi.fn<() => Promise<string>>(),
      setText: vi.fn<(text: string) => Promise<void>>(),
    },
    execSync: vi.fn<typeof NodeChildProcess.execSync>(),
    spawn: vi.fn<typeof NodeChildProcess.spawn>(),
    platform: vi.fn<() => NodeJS.Platform>(),
    isWaylandSession: vi.fn<() => boolean>(),
  };
});

vi.mock("../src/utils/clipboard-native.ts", () => {
  return {
    clipboard: mocks.clipboard,
  };
});

vi.mock("child_process", () => {
  return {
    execSync: mocks.execSync,
    spawn: mocks.spawn,
  };
});

vi.mock("os", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>();
  return {
    ...actual,
    platform: mocks.platform,
  };
});

vi.mock("../src/utils/clipboard-image.ts", () => {
  return {
    isWaylandSession: mocks.isWaylandSession,
  };
});

const mockedExecSync = vi.mocked(execSync);
const mockedSpawn = vi.mocked(spawn);
const mockedPlatform = vi.mocked(platform);

let originalWrite: typeof process.stdout.write;
let stdoutWrites: string[];
let nativeResolved = false;

function osc52Writes(): string[] {
  return stdoutWrites.filter((write) => write.startsWith("\x1b]52;c;"));
}

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.stubEnv("SSH_CONNECTION", "");
  vi.stubEnv("SSH_CLIENT", "");
  vi.stubEnv("MOSH_CONNECTION", "");
  stdoutWrites = [];
  nativeResolved = false;
  mocks.clipboard.getText.mockReset();
  mocks.clipboard.setText.mockReset();
  mocks.execSync.mockReset();
  mocks.spawn.mockReset();
  mocks.platform.mockReset();
  mocks.isWaylandSession.mockReset();
  mockedPlatform.mockReturnValue("darwin");
  mocks.isWaylandSession.mockReturnValue(false);
  mocks.clipboard.getText.mockResolvedValue("");
  mocks.clipboard.setText.mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    nativeResolved = true;
  });
  originalWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((...args: Parameters<typeof process.stdout.write>) => {
    const [chunk] = args;
    if (typeof chunk === "string" && chunk.startsWith("\x1b]52;c;")) {
      stdoutWrites.push(chunk);
      return true;
    }
    return originalWrite(...args);
  }) as typeof process.stdout.write;
});

afterEach(() => {
  process.stdout.write = originalWrite;
  vi.unstubAllEnvs();
});

describe("readClipboardText", () => {
  test("returns native clipboard text", async () => {
    const { readClipboardText } = await import("../src/utils/clipboard.ts");
    mocks.clipboard.getText.mockResolvedValue("clipboard text");

    await expect(readClipboardText()).resolves.toBe("clipboard text");
  });

  test("returns null for empty or unavailable clipboard text", async () => {
    const { readClipboardText } = await import("../src/utils/clipboard.ts");
    await expect(readClipboardText()).resolves.toBeNull();

    mocks.clipboard.getText.mockRejectedValue(new Error("clipboard unavailable"));
    await expect(readClipboardText()).resolves.toBeNull();
  });
});

describe("copyToClipboard", () => {
  test("local native success skips OSC 52 and shell fallbacks", async () => {
    const { copyToClipboard } = await import("../src/utils/clipboard.ts");
    await copyToClipboard("hello");

    expect(mocks.clipboard.setText).toHaveBeenCalledWith("hello");
    expect(osc52Writes()).toHaveLength(0);
    expect(mockedExecSync).not.toHaveBeenCalled();
    expect(mockedSpawn).not.toHaveBeenCalled();
  });

  test("remote native success emits OSC 52 after native write", async () => {
    const { copyToClipboard } = await import("../src/utils/clipboard.ts");
    vi.stubEnv("SSH_CONNECTION", "client server");
    mocks.clipboard.setText.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      expect(osc52Writes()).toHaveLength(0);
      nativeResolved = true;
    });

    await copyToClipboard("hello");

    expect(nativeResolved).toBe(true);
    expect(osc52Writes()).toHaveLength(1);
    expect(mockedExecSync).not.toHaveBeenCalled();
  });

  test("local shell fallback success skips OSC 52", async () => {
    const { copyToClipboard } = await import("../src/utils/clipboard.ts");
    mocks.clipboard.setText.mockRejectedValue(new Error("native failed"));
    mockedExecSync.mockReturnValue(Buffer.alloc(0));

    await copyToClipboard("hello");

    expect(mockedExecSync).toHaveBeenCalledWith("pbcopy", {
      input: "hello",
      stdio: ["pipe", "ignore", "ignore"],
      timeout: 5000,
    });
    expect(osc52Writes()).toHaveLength(0);
  });

  test("uses OSC 52 fallback when native and shell tools fail", async () => {
    const { copyToClipboard } = await import("../src/utils/clipboard.ts");
    mocks.clipboard.setText.mockRejectedValue(new Error("native failed"));
    mockedExecSync.mockImplementation(() => {
      throw new Error("pbcopy failed");
    });

    await copyToClipboard("hello");

    expect(osc52Writes()).toHaveLength(1);
  });

  test("does not emit oversized OSC 52 payloads", async () => {
    const { copyToClipboard } = await import("../src/utils/clipboard.ts");
    mocks.clipboard.setText.mockRejectedValue(new Error("native failed"));
    mockedExecSync.mockImplementation(() => {
      throw new Error("pbcopy failed");
    });

    await expect(copyToClipboard("x".repeat(80_000))).rejects.toThrow(
      "Failed to copy to clipboard",
    );
    expect(osc52Writes()).toHaveLength(0);
  });
});

describe("copyToClipboardVerified", () => {
  test("does not report a verified success when OSC 52 is the only channel that fired", async () => {
    const { copyToClipboardVerified } = await import("../src/utils/clipboard.ts");
    mocks.clipboard.setText.mockRejectedValue(new Error("native failed"));
    mockedExecSync.mockImplementation(() => {
      throw new Error("pbcopy failed");
    });

    await expect(copyToClipboardVerified("hello")).resolves.toBe(false);
    expect(osc52Writes()).toHaveLength(1);
  });

  test("reports a verified success for a confirmed native write", async () => {
    const { copyToClipboardVerified } = await import("../src/utils/clipboard.ts");

    await expect(copyToClipboardVerified("hello")).resolves.toBe(true);
    expect(osc52Writes()).toHaveLength(0);
  });

  test("reports a verified success for a confirmed native write even when OSC 52 also fires on a remote session", async () => {
    const { copyToClipboardVerified } = await import("../src/utils/clipboard.ts");
    vi.stubEnv("SSH_CONNECTION", "client server");

    await expect(copyToClipboardVerified("hello")).resolves.toBe(true);
    expect(osc52Writes()).toHaveLength(1);
  });

  test("reports a verified success for a confirmed shell fallback write", async () => {
    const { copyToClipboardVerified } = await import("../src/utils/clipboard.ts");
    mocks.clipboard.setText.mockRejectedValue(new Error("native failed"));
    mockedExecSync.mockReturnValue(Buffer.alloc(0));

    await expect(copyToClipboardVerified("hello")).resolves.toBe(true);
    expect(osc52Writes()).toHaveLength(0);
  });

  test("still rejects when every channel fails", async () => {
    const { copyToClipboardVerified } = await import("../src/utils/clipboard.ts");
    mocks.clipboard.setText.mockRejectedValue(new Error("native failed"));
    mockedExecSync.mockImplementation(() => {
      throw new Error("pbcopy failed");
    });

    await expect(copyToClipboardVerified("x".repeat(80_000))).rejects.toThrow(
      "Failed to copy to clipboard",
    );
  });
});
