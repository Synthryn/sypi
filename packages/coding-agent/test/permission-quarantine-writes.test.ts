/**
 * The write side of the untrusted-content quarantine: the same session that has
 * its egress gated must not keep silently editing the workspace.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { canAutoApprovePermission } from "../src/core/permission-auto-approval.ts";
import { createPermissionApprovalHost } from "../src/core/permission-approval-provider.ts";
import { PermissionAuthorityService } from "../src/core/permission-authority-service.ts";
import { PermissionGuardStore } from "../src/core/permission-guard-store.ts";
import { PermissionRulesetStore } from "../src/core/permission-ruleset-store.ts";
import type { AuthorityRequest } from "../src/core/tool-authority.ts";

const tempDirs: string[] = [];

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), "sypi-quarantine-write-test-"));
  tempDirs.push(directory);
  return directory;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

/** The autopilot wiring from sdk.ts and the MCP server, with the prompt recorded. */
function autopilotSession(cwd: string, agentDir: string) {
  const prompts: string[] = [];
  let service: PermissionAuthorityService | undefined;
  const directory = join(agentDir, "permissions");
  const host = createPermissionApprovalHost({
    cwd,
    agentDir,
    isProjectTrusted: () => true,
    autoApprove: (operation) =>
      canAutoApprovePermission(
        { posture: "autopilot", autoApprove: [] },
        operation.query,
        operation.commands,
        operation.cwd,
        service?.quarantineState() ?? { tainted: true },
      ),
    prompt: async (operation) => {
      prompts.push(operation.title);
      return "deny once";
    },
  });
  service = new PermissionAuthorityService({
    approvalHost: host,
    rulesets: new PermissionRulesetStore({ directory: () => directory }),
    guards: new PermissionGuardStore({ directory: () => directory }),
    agentDir,
  });
  return { prompts, service };
}

function writeRequest(cwd: string, path: string): AuthorityRequest {
  return {
    tool: "write",
    toolCallId: "call",
    args: { path },
    cwd,
    projectTrusted: true,
    notify: () => {},
  };
}

describe("quarantined sessions and workspace writes", () => {
  it("requires a decision for an in-workspace write once untrusted content is in context", async () => {
    const cwd = tempDir();
    const { prompts, service } = autopilotSession(cwd, tempDir());

    expect(await service.decide(writeRequest(cwd, "note.txt"))).toEqual({ outcome: "allow" });
    expect(prompts).toEqual([]);

    expect(service.armToolResult("web", false, true)).toBe(true);
    const verdict = await service.decide(writeRequest(cwd, "note.txt"));

    expect(verdict.outcome).toBe("reject");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("note.txt");
  });

  it("auto-approves writes again after the quarantine is re-armed", async () => {
    const cwd = tempDir();
    const { prompts, service } = autopilotSession(cwd, tempDir());

    service.armToolResult("mcp", false, true, { server: "notes", op: "call", tool: "get" });
    await service.decide(writeRequest(cwd, "note.txt"));
    expect(prompts).toHaveLength(1);

    expect(service.rearm()).toBe(true);
    expect(await service.decide(writeRequest(cwd, "note.txt"))).toEqual({ outcome: "allow" });
    expect(prompts).toHaveLength(1);
  });

  it("keeps the fast path closed when no taint state reaches the approval host", () => {
    const cwd = tempDir();
    expect(
      canAutoApprovePermission(
        { posture: "autopilot", autoApprove: [] },
        { tool: "write", path: "note.txt" },
        [],
        cwd,
        { tainted: true, source: "web" },
      ),
    ).toBe(false);
  });
});
