import { expect, it } from "vitest";
import { runtimeArguments } from "../../apps/sypi/src/runtime/launch-args.ts";
import { allowedProgram } from "../../packages/runtime/src/commands/command-platform.ts";
import { canonicalExecutable } from "../../packages/runtime/src/sessions/command-policy.ts";

it("the default settings give the agent its command tool, with a shell that exists here", () => {
  const args = runtimeArguments("state", "workspace", 250, false, {
    files: ".",
    fileWrites: ".",
    commands: ["/bin/sh"],
    commandApproval: "always-ask",
  });
  const named = args[args.indexOf("--allow-command") + 1];
  expect(named).toBe("/bin/sh");
  const program = allowedProgram(named ?? "") ?? "";
  expect(canonicalExecutable(program)).toBe(program);
});
