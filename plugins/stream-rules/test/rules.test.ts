import { expect, it } from "vitest";
import type { PluginHookTool } from "@synthryn/sypi/sdk/hooks";
import {
  callOf,
  compile,
  glob,
  matchesCall,
  settings,
  streamedPath,
  type Compiled,
} from "../src/rules.ts";

const write = (path: string): PluginHookTool => ({
  kind: "write",
  callId: "c",
  path,
  mode: "create",
  expectedRevision: null,
  content: "x",
});
const command = (...argv: string[]): PluginHookTool => ({
  kind: "command",
  callId: "c",
  executable: "git",
  argv,
  cwd: "/w",
  why: "",
});
const refused = (value: unknown) => () => settings(value);
const only = (rule: Record<string, unknown>) =>
  compile(settings({ rules: [{ id: "r", action: "hold", watch: "tool", ...rule }] }).rules);
const hits = (rule: Record<string, unknown>, tool: PluginHookTool) =>
  matchesCall(only(rule).at(0) as Compiled, callOf(tool, "/w"));

it("globs keep * inside a folder, let ** cross folders and match bare names anywhere", () => {
  expect(glob("src/**").test("src/a/b.ts")).toBe(true);
  expect(glob("src/*.ts").test("src/a/b.ts")).toBe(false);
  expect(glob("*.lock").test("deep/dir/yarn.lock")).toBe(true);
  expect(glob("docs/").test("docs/x.md")).toBe(true);
  expect(glob("src/**").test("lib/src/a.ts")).toBe(false);
});

it("a tool rule needs every condition it names", () => {
  const rule = { tools: ["write"], outside: ["src/**"] };
  expect(hits(rule, write("README.md"))).toBe(true);
  expect(hits(rule, write("/w/src/a.ts"))).toBe(false);
  expect(hits({ ...rule, paths: ["*.md"] }, write("README.md"))).toBe(true);
  expect(hits({ ...rule, paths: ["*.ts"] }, write("README.md"))).toBe(false);
  expect(hits(rule, command("status"))).toBe(false);
  expect(hits({ tools: ["command"], pattern: "push .*--force" }, command("push", "--force"))).toBe(
    true,
  );
  expect(hits({ tools: ["command"], pattern: "push .*--force" }, command("push"))).toBe(false);
});

it("settings are refused as a whole when a rule is malformed, never guessed", () => {
  const rule = { id: "r", watch: "text", action: "remind", pattern: "x" };
  expect(settings({ rules: [rule] }).rules).toHaveLength(1);
  expect(settings(null).rules.map((entry) => entry.id)).toEqual([
    "secret-in-output",
    "todo-mentioned",
  ]);
  expect(refused({ rules: [{ ...rule, action: "hold" }] })).toThrow("only a tool rule");
  expect(refused({ rules: [{ ...rule, pattern: "(" }] })).toThrow("not a regular expression");
  expect(refused({ rules: [{ ...rule, watch: "tool", pattern: undefined }] })).toThrow(
    "needs tools",
  );
  expect(refused({ rules: [rule, rule] })).toThrow("unique");
  expect(refused({ rules: [{ ...rule, surprise: 1 }] })).toThrow("unknown rule setting");
  expect(refused({ maxReminderBytes: 5 })).toThrow("maxReminderBytes");
  expect(refused({ repeatMode: "twice" })).toThrow("repeatMode");
  expect(refused({ repeatGap: 51 })).toThrow("repeatGap");
  expect(refused({ rules: [{ ...rule, description: "x".repeat(161) }] })).toThrow("description");
});

it("matches path rules against Windows paths, on Windows only", () => {
  const rule = only({ paths: ["db/**"] });
  const on = (path: string, workspace: string, windows: boolean) =>
    matchesCall(rule.at(0) as Compiled, callOf(write(path), workspace, windows));
  for (const path of ["C:\\ws\\db\\a.sql", "c:/ws/db/a.sql", "db\\a.sql", ".\\db\\a.sql"])
    for (const workspace of ["C:\\ws", "c:\\ws", "C:\\ws\\"])
      expect(on(path, workspace, true), `${path} in ${workspace}`).toBe(true);
  expect(on("C:\\other\\db\\a.sql", "C:\\ws", true)).toBe(false);
  expect(streamedPath('{"path":"C:\\\\ws\\\\db\\\\a.sql"', "c:\\ws", true)).toBe("db/a.sql");
  // A backslash is a file-name character elsewhere.
  expect(on("db\\a.sql", "/w", false)).toBe(false);
  expect(on("/W/db/a.sql", "/w", false)).toBe(false);
});
