import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { relaunch } from "../../../../apps/sypi/src/features/quit/restart.ts";
import { takeWindowId, windowId } from "../../../../apps/sypi/src/runtime/window-id.ts";

const root = mkdtempSync(join(tmpdir(), "sypi-window-id-"));
const { argv } = process;
afterEach(() => {
  process.argv = argv;
  rmSync(root, { recursive: true, force: true });
});

it("goes on in the SyPi that /restart starts, and in no other program", async () => {
  const script = join(root, "next.cjs");
  const seen = join(root, "env.json");
  writeFileSync(
    script,
    `require("fs").writeFileSync(${JSON.stringify(seen)}, JSON.stringify(process.env))`,
  );
  process.argv = [argv[0] ?? "", script];
  expect(await relaunch([])).toBe(0);
  const next = JSON.parse(readFileSync(seen, "utf8")) as NodeJS.ProcessEnv;
  const before = windowId();
  vi.resetModules();
  const restarted = await import("../../../../apps/sypi/src/runtime/window-id.ts");
  restarted.takeWindowId(next);
  expect(restarted.windowId()).toBe(before);
  expect(Object.values(next)).not.toContain(before);
});

it("keeps its own ID when what it was handed is not one", () => {
  const before = windowId();
  takeWindowId({ SYPI_WINDOW_ID: "x\0y" });
  expect(windowId()).toBe(before);
});
