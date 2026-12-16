import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { CommandToolCall } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import { setCommandEnvironmentPass } from "../../../../packages/runtime/src/sessions/command-policy.ts";
import { actionForCall } from "../../../../packages/runtime/src/sessions/command-result.ts";
import { retainedCall } from "../../../../packages/runtime/src/sessions/retained-call.ts";

let root: string;
let bin: string;
let savedPath: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(realpathSync("/tmp"), "sypi-bare-name-"));
  bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "tool"), "#!/bin/sh\n");
  chmodSync(join(bin, "tool"), 0o755);
  writeFileSync(join(bin, "plain"), "data");
  savedPath = process.env["PATH"];
  process.env["PATH"] = bin;
  setCommandEnvironmentPass(["PATH"]);
});

afterEach(() => {
  setCommandEnvironmentPass([]);
  if (savedPath === undefined) delete process.env["PATH"];
  else process.env["PATH"] = savedPath;
  rmSync(root, { recursive: true, force: true });
});

const call = (executable: string): CommandToolCall => ({
  kind: "command",
  callId: "c",
  executable,
  argv: ["x"],
  cwd: ".",
  why: "test",
});

it("resolves a bare name on the passed PATH to the program policy will judge", () => {
  const result = actionForCall(call("tool"), root);
  expect(result).toMatchObject({ status: "ready" });
  if (result.status === "ready") expect(result.action.executable).toBe(join(bin, "tool"));
});

it("refuses a bare name PATH does not find, a non-executable file and a relative path", () => {
  expect(actionForCall(call("missing"), root).status).toBe("refused");
  expect(actionForCall(call("plain"), root).status).toBe("refused");
  expect(actionForCall(call("./tool"), root).status).toBe("refused");
  expect(actionForCall(call("bin/tool"), root).status).toBe("refused");
});

it("finds nothing by bare name when PATH is not passed to commands", () => {
  setCommandEnvironmentPass([]);
  expect(actionForCall(call("tool"), root).status).toBe("refused");
});

it("shows a program PATH finds by its bare name, and any other by its path", () => {
  const show = (executable: string) =>
    retainedCall(
      {
        retainedOriginal: () => ({ operation: { action: { executable, argv: [], cwd: root } } }),
      } as never,
      { value: {}, effect: {}, scope: {}, profileId: "p", root, policy: {} } as never,
    )?.input;
  expect(show(join(bin, "tool"))).toMatchObject({ executable: "tool" });
  expect(show("/usr/bin/other")).toMatchObject({ executable: "/usr/bin/other" });
});
