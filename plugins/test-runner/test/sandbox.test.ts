import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { setSandbox, systemHost } from "../../../packages/runtime/src/commands/sandbox.ts";
import { setCommandSafety } from "../../../packages/runtime/src/sessions/command-policy.ts";
import { harness, makeWorkspace, type Workspace } from "./helpers.ts";

let home = "";
let workspace: Workspace | undefined;
afterEach(() => {
  setSandbox("off");
  setCommandSafety({ deny: [] });
  workspace?.remove();
  if (home) rmSync(home, { recursive: true, force: true });
});

const project = (file: string) => {
  const made = makeWorkspace();
  made.write("secret.test.js", file);
  return made;
};

it.runIf(systemHost.platform === "darwin" || systemHost.tool("bwrap") !== undefined)(
  "a test cannot read the person's keys in a sandboxed session",
  async () => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "sypi-home-")));
    mkdirSync(join(home, ".ssh"));
    writeFileSync(join(home, ".ssh", "id"), "planted");
    workspace = project(
      `require("node:test")("read", () => require("node:fs").readFileSync(${JSON.stringify(join(home, ".ssh", "id"))}));`,
    );
    setSandbox("workspace", { ...systemHost, home });
    const result = await harness(workspace, { framework: "node" }).invoke({});
    expect([result.passed, result.failed]).toEqual([0, 1]);
    expect(result.text).toMatch(/EPERM|EACCES/u);
  },
);

it("a denied command rule stops the run", async () => {
  workspace = project(`require("node:test")("ran", () => {});`);
  setCommandSafety({ deny: ["node"] });
  const result = await harness(workspace, { framework: "node" }).invoke({});
  expect(result.passed).toBe(0);
  expect(result.text).toContain("standing deny pattern");
});
