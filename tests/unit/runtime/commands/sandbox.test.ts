import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { runOwnedCommand } from "../../../../packages/runtime/src/commands/process-runner.ts";
import {
  bwrapArguments,
  sandboxRefusal,
  sandboxed,
  seatbeltProfile,
  setSandbox,
  systemHost,
  type SandboxHost,
} from "../../../../packages/runtime/src/commands/sandbox.ts";

afterEach(() => setSandbox("off"));

const base = resolve(".cache");
mkdirSync(base, { recursive: true });
const fresh = () => realpathSync(mkdtempSync(join(base, "sandbox-")));
const available = systemHost.platform === "darwin" || systemHost.tool("bwrap") !== undefined;

async function write(root: string, target: string) {
  const command = sandboxed(
    { executable: "/bin/sh", argv: ["-c", 'echo hi > "$1"', "sh", target], cwd: root },
    root,
  );
  return runOwnedCommand({
    ...command,
    cwd: root,
    env: {},
    deadlineMs: 20_000,
    maxStdoutBytes: 1000,
    maxStderrBytes: 1000,
  });
}

it.runIf(available)("workspace mode writes inside the workspace and nowhere else", async () => {
  const workspace = fresh();
  const sibling = fresh();
  try {
    setSandbox("workspace");
    expect((await write(workspace, join(workspace, "in.txt"))).exitCode).toBe(0);
    expect(existsSync(join(workspace, "in.txt"))).toBe(true);
    expect((await write(workspace, join(sibling, "out.txt"))).exitCode).not.toBe(0);
    expect(existsSync(join(sibling, "out.txt"))).toBe(false);
    setSandbox("off");
    expect((await write(workspace, join(sibling, "out.txt"))).exitCode).toBe(0);
    expect(existsSync(join(sibling, "out.txt"))).toBe(true);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(sibling, { recursive: true, force: true });
  }
});

const host = (platform: NodeJS.Platform, tools: Record<string, string>): SandboxHost => ({
  platform,
  tool: (name) => tools[name],
  home: "/home/u",
  tmp: "/tmp",
  exists: () => true,
  real: (path) => path,
});

it("refuses commands when the platform tool is missing, and not when it is present or off", () => {
  expect(sandboxRefusal("workspace", host("linux", {}))).toMatch(/bubblewrap/u);
  expect(sandboxRefusal("workspace", host("darwin", {}))).toMatch(/sandbox-exec/u);
  expect(sandboxRefusal("workspace", host("win32", {}))).toMatch(/not supported/u);
  expect(sandboxRefusal("workspace", host("linux", { bwrap: "/usr/bin/bwrap" }))).toBeUndefined();
  expect(sandboxRefusal("off", host("linux", {}))).toBeUndefined();
});

it("wraps a command in bwrap with the workspace writable and the rest read-only", () => {
  const command = { executable: "/bin/ls", argv: ["-l"], cwd: "/ws" };
  const wrapped = sandboxed(
    command,
    "/ws",
    "workspace",
    host("linux", { bwrap: "/usr/bin/bwrap" }),
  );
  expect(wrapped.executable).toBe("/usr/bin/bwrap");
  expect(wrapped.argv).toEqual([
    ...bwrapArguments(["/ws", "/tmp", "/var/tmp", "/home/u/.cache", "/home/u/.npm"], "/ws"),
    "/bin/ls",
    "-l",
  ]);
  expect(wrapped.argv.slice(0, 3)).toEqual(["--ro-bind", "/", "/"]);
  expect(wrapped.argv).toContain("--die-with-parent");
  expect(sandboxed(command, "/ws", "off", host("linux", {}))).toBe(command);
});

it("escapes folder names in the Seatbelt profile", () => {
  expect(seatbeltProfile(['/a"b'])).toContain('(subpath "/a\\"b")');
});
