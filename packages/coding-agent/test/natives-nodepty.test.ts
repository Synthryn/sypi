import { platform } from "node:os";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  spawn: vi.fn<(...args: readonly unknown[]) => unknown>(),
}));

vi.mock("node-pty", () => ({
  default: { spawn: fake.spawn },
}));

import { probeNative } from "../../src/core/natives.ts";

describe.skipIf(platform() === "win32")("node-pty native probe", () => {
  beforeEach(() => {
    fake.spawn.mockReset();
  });

  it("returns a failed probe when deferred input writes throw", async () => {
    const write = vi.fn<() => void>(() => {
      throw new Error("pty already closed");
    });
    fake.spawn.mockReturnValue({
      onData: vi.fn<(listener: (data: string) => void) => void>(),
      onExit: vi.fn<(listener: () => void) => void>(),
      write,
      kill: vi.fn<() => void>(),
    });

    await expect(probeNative("node-pty")).resolves.toMatchObject({
      id: "node-pty",
      status: "failed",
      detail: "could not write probe input: pty already closed",
    });
    expect(write).toHaveBeenCalledWith("pty-probe\r");
  });
});
