import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  batchArguments,
  setCommandHost,
} from "../../../../packages/runtime/src/commands/command-platform.ts";
import { resolveProgram } from "../../../../packages/runtime/src/commands/compound-command.ts";
import { onPath } from "../../../../packages/runtime/src/mcp/project-file.ts";

describe("batch files on Windows", () => {
  beforeEach(() => setCommandHost({ platform: "win32", env: { SystemRoot: "C:\\Windows" } }));
  afterEach(() => setCommandHost());

  const npx = "C:\\Program Files\\nodejs\\npx.cmd";

  it("runs one through the system cmd.exe with every word quoted", () => {
    expect(batchArguments(npx, ["-y", "a b&c|d<e>f^g(h)", "C:\\dir\\", ""])).toEqual({
      executable: "C:\\Windows\\System32\\cmd.exe",
      argv: [
        "/d",
        "/e:on",
        "/v:off",
        "/s",
        "/c",
        `""${npx}" "-y" "a b&c|d<e>f^g(h)" "C:\\dir\\\\" """`,
      ],
    });
  });

  it.each(["%PATH%", "!PATH!", 'a" & calc & "', "a\r\ncalc", "a\0b", "a\tb", "x".repeat(8_000)])(
    "refuses the argument %j",
    (argument) => {
      expect(batchArguments(npx, [argument])).toHaveProperty("why");
    },
  );

  it("refuses such a path, and any batch file without SystemRoot", () => {
    expect(batchArguments("C:\\100%\\npx.cmd", [])).toHaveProperty("why");
    setCommandHost({ platform: "win32", env: {} });
    expect(batchArguments(npx, [])).toHaveProperty("why");
  });

  it("finds a shim for an MCP server but not for a command", () => {
    const bin = realpathSync(mkdtempSync(join(tmpdir(), "sypi-shim-")));
    try {
      // npm installs a shell script beside the shim; Windows cannot start that one.
      writeFileSync(join(bin, "npx"), "#!/bin/sh\n", { mode: 0o755 });
      writeFileSync(join(bin, "npx.cmd"), "@echo off\n", { mode: 0o755 });
      expect(onPath("npx", bin)).toBe(join(bin, "npx.cmd"));
      expect(resolveProgram("npx", { PATH: bin })).toBeUndefined();
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});
