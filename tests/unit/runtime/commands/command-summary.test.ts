import { expect, it } from "vitest";
import { commandApprovalSummary } from "../../../../packages/runtime/src/commands/command-summary.ts";

const action = (cwd: string) => ({ executable: "ls", argv: ["-la"], cwd, environment: {} });

it("names where the command runs, relative to the workspace", () => {
  expect(commandApprovalSummary(action("/w/pkg/sub"), "/w")).toBe("Run ls -la in pkg/sub");
  expect(commandApprovalSummary(action("/w"), "/w")).toBe("Run ls -la in .");
  expect(commandApprovalSummary(action("/etc"), "/w")).toBe("Run ls -la in /etc");
});

it("quotes arguments that contain whitespace, quotes or are empty", () => {
  const run = (argv: string[]) => commandApprovalSummary({ ...action("/w"), argv }, "/w");
  expect(run(["-m", "fix it"])).toBe("Run ls -m 'fix it' in .");
  expect(run(["it's"])).toBe("Run ls 'it'\\''s' in .");
  expect(run([""])).toBe("Run ls '' in .");
  expect(run(["a\tb", '"x"'])).toBe("Run ls 'a\tb' '\"x\"' in .");
  expect(run(["-la", "/tmp/x.txt"])).toBe("Run ls -la /tmp/x.txt in .");
});
