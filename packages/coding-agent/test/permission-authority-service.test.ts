import { describe, expect, it } from "vitest";
import type { PermissionApprovalHost } from "../src/core/permission-approval-host.ts";
import { PermissionAuthorityService } from "../src/core/permission-authority-service.ts";
import { PermissionGuardStore } from "../src/core/permission-guard-store.ts";
import { PermissionRulesetStore } from "../src/core/permission-ruleset-store.ts";
import type { PermissionRule } from "../src/core/permission-rules.ts";
import type { AuthorityRequest, AuthorityVerdict } from "../src/core/tool-authority.ts";

function request(command: string): AuthorityRequest {
  return { tool: "bash", toolCallId: "call", args: { command }, cwd: "/work", notify: () => {} };
}

function service(
  rules: readonly PermissionRule[],
  approvalHost: PermissionApprovalHost,
  options: { readonly unreadableRules?: boolean } = {},
): PermissionAuthorityService {
  const rulesets = new PermissionRulesetStore({
    directory: () => "/rules",
    mtimeMs: () => {
      if (options.unreadableRules) throw new Error("disk failed");
      return 1;
    },
    readText: () => rules.map((rule) => JSON.stringify(rule)).join("\n"),
  });
  return new PermissionAuthorityService({
    approvalHost,
    rulesets,
    guards: new PermissionGuardStore({ directory: () => "/rules", readText: () => "{}" }),
    agentDir: "/tmp/sypi-permission-authority-service",
  });
}

function createApprovalHost(choice?: string, autoApprove = false): PermissionApprovalHost {
  return {
    operate: async (operation) => {
      if (operation.op === "resolve")
        return { op: "resolve", posture: "suggest", ruleset: "personal" };
      if (operation.op === "autoApprove") return { op: "autoApprove", allowed: autoApprove };
      if (operation.op === "prompt")
        return choice === undefined ? { op: "prompt" } : { op: "prompt", choice };
      if (operation.op === "remember") return { op: "remember", written: true };
      return { op: "clearLedger" };
    },
  };
}

function expectRejected(
  verdict: AuthorityVerdict,
  gate: "security" | "correctness",
): Extract<AuthorityVerdict, { readonly outcome: "reject" }> {
  expect(verdict.outcome).toBe("reject");
  if (verdict.outcome !== "reject") throw new Error("expected permission rejection");
  expect(verdict.gate).toBe(gate);
  return verdict;
}

describe("PermissionAuthorityService decision matrix", () => {
  it("preserves explicit deny above every approval path", async () => {
    const verdict = await service(
      [{ action: "deny", tool: "bash", command: "git push" }],
      createApprovalHost("allow once"),
    ).decide(request("git push origin main"));
    expect(expectRejected(verdict, "security").reason).toContain('"personal" approval policy');
  });

  it("keeps catastrophic floor active despite an explicit allow", async () => {
    const verdict = await service(
      [{ action: "allow", tool: "bash", command: "rm -rf /" }],
      createApprovalHost(),
    ).decide(request("rm -rf /"));
    expect(expectRejected(verdict, "security").reason).toContain("mandatory command safety floor");
  });

  it("allows a clean explicit allow without asking", async () => {
    await expect(
      service(
        [{ action: "allow", tool: "bash", command: "git status" }],
        createApprovalHost(),
      ).decide(request("git status")),
    ).resolves.toEqual({ outcome: "allow" });
  });

  it("keeps ask semantics: host auto-approval allows only clean asks", async () => {
    await expect(
      service([], createApprovalHost(undefined, true)).decide(request("git status")),
    ).resolves.toEqual({ outcome: "allow" });
  });

  it("allows an ask only after a one-time host approval", async () => {
    await expect(
      service([], createApprovalHost("allow once")).decide(request("git status")),
    ).resolves.toEqual({ outcome: "allow" });
  });

  it("fails closed when trusted ruleset cannot be read", async () => {
    const verdict = await service([], createApprovalHost(), { unreadableRules: true }).decide(
      request("git status"),
    );
    expect(expectRejected(verdict, "correctness").remedy).toContain("malformed permission policy");
  });

  it("arms after untrusted content and rearm releases quarantine", async () => {
    const instance = service([], createApprovalHost());
    expect(instance.armToolResult("read", false, false)).toBe(true);
    expect(await instance.decide(request("curl https://example.test"))).toMatchObject({
      outcome: "reject",
      gate: "security",
    });
    expect(instance.rearm()).toBe(true);
    await expect(instance.decide(request("curl https://example.test"))).resolves.toMatchObject({
      outcome: "reject",
      gate: "security",
    });
  });
});
