import { expect, it } from "vitest";
import { commandApprovalSummary } from "./command-summary.ts";

const action = (cwd: string) => ({ executable: "ls", argv: ["-la"], cwd, environment: {} });

it("names where the command runs, relative to the workspace", () => {
  expect(commandApprovalSummary(action("/w/pkg/sub"), "/w")).toBe("Run ls -la in pkg/sub");
  expect(commandApprovalSummary(action("/w"), "/w")).toBe("Run ls -la in .");
  expect(commandApprovalSummary(action("/etc"), "/w")).toBe("Run ls -la in /etc");
});
