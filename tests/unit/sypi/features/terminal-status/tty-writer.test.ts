import type * as fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { ttyWriter } from "../../../../../apps/sypi/src/features/terminal-status/osc.ts";

const opened = vi.hoisted(() => [] as string[]);

vi.mock("node:fs", async (original) => ({
  ...(await original<typeof fs>()),
  openSync: (path: string) => (opened.push(path), 7),
  writeSync: (_fd: number, text: string | Uint8Array) => text.length,
}));

describe("ttyWriter", () => {
  it("opens the console on Windows, which has no /dev/tty", () => {
    const was = process.stdout.isTTY;
    process.stdout.isTTY = true;
    try {
      ttyWriter("win32")("x");
      ttyWriter("linux")("x");
    } finally {
      process.stdout.isTTY = was;
    }
    expect(opened).toEqual(["\\\\.\\CONOUT$", "/dev/tty"]);
  });
});
