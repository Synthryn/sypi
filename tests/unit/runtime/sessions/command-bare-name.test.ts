import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { CommandToolCall } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import {
  passedCommandEnvironment,
  setCommandEnvironmentPass,
} from "../../../../packages/runtime/src/sessions/command-policy.ts";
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
  expect(result).toMatchObject({ status: "ready", action: { executable: join(bin, "tool") } });
});

it("refuses a bare name PATH does not find, a non-executable file and a relative path", () => {
  expect(actionForCall(call("missing"), root).status).toBe("refused");
  expect(actionForCall(call("plain"), root).status).toBe("refused");
  expect(actionForCall(call("./tool"), root).status).toBe("refused");
  expect(actionForCall(call("bin/tool"), root).status).toBe("refused");
});

it("finds a program on SyPi's own PATH, never one planted in the workspace", () => {
  setCommandEnvironmentPass([]);
  const workspace = join(root, "workspace");
  const planted = join(workspace, "node_modules", ".bin");
  mkdirSync(planted, { recursive: true });
  writeFileSync(join(planted, "tool"), "#!/bin/sh\n");
  chmodSync(join(planted, "tool"), 0o755);
  process.env["PATH"] = [planted, "node_modules/.bin", ".", bin].join(":");
  expect(actionForCall(call("tool"), workspace)).toMatchObject({
    status: "ready",
    action: { executable: join(bin, "tool") },
  });
  expect(passedCommandEnvironment(workspace)["PATH"]).toBe(bin);
});

it("passes over a PATH link that leads to a file in the workspace", () => {
  const workspace = join(root, "workspace");
  const links = join(root, "links");
  mkdirSync(workspace);
  mkdirSync(links);
  writeFileSync(join(workspace, "planted"), "#!/bin/sh\n");
  chmodSync(join(workspace, "planted"), 0o755);
  symlinkSync(join(workspace, "planted"), join(links, "tool"));
  symlinkSync(join(workspace, "planted"), join(links, "linked"));
  process.env["PATH"] = [links, bin].join(":");
  expect(actionForCall(call("linked"), workspace).status).toBe("refused");
  expect(actionForCall(call("tool"), workspace)).toMatchObject({
    status: "ready",
    action: { executable: join(bin, "tool") },
  });
});

it.runIf(process.platform === "darwin")(
  "passes over a PATH link into the workspace written in another letter case",
  () => {
    const workspace = join(root, "workspace");
    const links = join(root, "links");
    mkdirSync(workspace);
    mkdirSync(links);
    writeFileSync(join(workspace, "planted"), "#!/bin/sh\n");
    chmodSync(join(workspace, "planted"), 0o755);
    symlinkSync(join(root, "WORKSPACE", "planted"), join(links, "linked"));
    process.env["PATH"] = links;
    expect(actionForCall(call("linked"), workspace).status).toBe("refused");
    expect(actionForCall(call("linked"), join(root, "WorkSpace")).status).toBe("refused");
  },
);

it("names a program it cannot find", () => {
  expect(actionForCall(call("missing"), root)).toMatchObject({
    status: "refused",
    detail: expect.stringContaining('"missing" was not found'),
  });
});

it("shows a program PATH finds by its bare name, and any other by its path", () => {
  const show = (executable: string) =>
    retainedCall(
      {
        retainedOriginal: () => ({ operation: { action: { executable, argv: [], cwd: root } } }),
      } as never,
      {
        value: {},
        effect: {},
        scope: {},
        profileId: "p",
        root: `${root}/other`,
        policy: {},
      } as never,
    )?.input;
  expect(show(join(bin, "tool"))).toMatchObject({ executable: "tool" });
  expect(show("/usr/bin/other")).toMatchObject({ executable: "/usr/bin/other" });
});
