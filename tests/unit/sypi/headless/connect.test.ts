import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runHeadless } from "../../../../apps/sypi/src/headless/index.ts";
import { io, start } from "./harness.ts";

it("--print --connect uses the runtime that already serves that folder", async () => {
  const runtime = await start();
  const home = mkdtempSync(join(tmpdir(), "sypi-connect-home-"));
  try {
    const streams = io();
    const code = await runHeadless(
      ["--print", "hi", "--connect", runtime.stateDirectory, "--workspace", runtime.workspace],
      streams,
      { SYPI_HOME: home },
    );
    expect(streams.out).toBe("answer 1\n");
    expect(code).toBe(0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
