import { describe, expect, it } from "vitest";
import {
  AUTHORITY_CEILING_ENV,
  corePermissionQuarantineState,
  authorizeToolCall,
  rearmCorePermissionQuarantine,
  registerCompatibilityAuthorityDecider,
  runWithToolAuthority,
  ToolAuthority,
  type AuthorityDecider,
  type AuthorityRequest,
} from "../src/core/tool-authority.ts";
import type { PermissionApprovalHost } from "../src/core/permission-approval-host.ts";
import { PermissionAuthorityService } from "../src/core/permission-authority-service.ts";
import { PermissionGuardStore } from "../src/core/permission-guard-store.ts";
import { PermissionRulesetStore } from "../src/core/permission-ruleset-store.ts";

function request(overrides: Partial<AuthorityRequest> = {}): AuthorityRequest {
  return {
    tool: "bash",
    toolCallId: "call",
    args: { command: "git status" },
    cwd: "/tmp",
    notify: () => {},
    ...overrides,
  };
}

function policyService(host: PermissionApprovalHost, rules = ""): PermissionAuthorityService {
  return new PermissionAuthorityService({
    approvalHost: host,
    rulesets: new PermissionRulesetStore({
      directory: () => "/tmp",
      mtimeMs: () => 1,
      readText: () => rules,
    }),
    guards: new PermissionGuardStore({ directory: () => "/tmp", readText: () => "{}" }),
    agentDir: "/tmp",
  });
}

describe("permission approval host binding", () => {
  it("keeps host private to one authority instance", () => {
    const host: PermissionApprovalHost = { operate: async () => ({ op: "clearLedger" }) };
    const bound = new ToolAuthority();
    const other = new ToolAuthority();
    bound.bindPermissionApprovalHost(host);
    expect(bound.permissionApprovalHost()).toBe(host);
    expect(other.permissionApprovalHost()).toBeUndefined();
    const service = new PermissionAuthorityService({
      approvalHost: host,
      rulesets: new PermissionRulesetStore({ directory: () => "/tmp" }),
      guards: new PermissionGuardStore({ directory: () => "/tmp" }),
      agentDir: "/tmp",
    });
    bound.bindPermissionAuthorityService(service);
    expect(bound.permissionAuthorityService()).toBe(service);
    expect(other.permissionAuthorityService()).toBeUndefined();
    expect(service.dependencies().agentDir).toBe("/tmp");
  });

  it("scopes prompt and ledger clearing to live authority request", async () => {
    let prompted = 0;
    let decided = 0;
    const authority = new ToolAuthority();
    authority.registerDecider({
      name: "test",
      decide: async () => {
        decided += 1;
        return { outcome: "reject", gate: "security", reason: "denied" };
      },
    } satisfies AuthorityDecider);
    authority.bindPermissionApprovalHost({ operate: async () => ({ op: "clearLedger" }) });
    const liveRequest = {
      tool: "write",
      toolCallId: "one",
      args: {},
      cwd: "/tmp",
      prompt: async () => {
        prompted += 1;
        return "allow";
      },
      notify: () => {},
    };
    const host = authority.permissionApprovalHostFor(liveRequest);
    if (host === undefined) throw new Error("expected approval host");
    expect(
      await host.operate({
        op: "prompt",
        title: "approve",
        query: { tool: "write" },
        options: ["allow"],
      }),
    ).toEqual({ op: "prompt", choice: "allow" });
    expect(prompted).toBe(1);
    await authority.authorize(liveRequest);
    await authority.authorize({ ...liveRequest, toolCallId: "two" });
    expect(decided).toBe(1);
    expect(await host.operate({ op: "clearLedger", reason: "rule changed" })).toEqual({
      op: "clearLedger",
    });
    await authority.authorize({ ...liveRequest, toolCallId: "three" });
    expect(decided).toBe(2);
  });

  it("installs package policy as an unreplaceable mandatory floor", async () => {
    const authority = new ToolAuthority();
    authority.bindPermissionAuthorityService(
      policyService(
        {
          operate: async (operation) =>
            operation.op === "resolve"
              ? { op: "resolve", posture: "suggest", ruleset: "personal" }
              : operation.op === "autoApprove"
                ? { op: "autoApprove", allowed: false }
                : operation.op === "prompt"
                  ? { op: "prompt" }
                  : operation.op === "remember"
                    ? { op: "remember", written: true }
                    : { op: "clearLedger" },
        },
        JSON.stringify({ action: "deny", tool: "bash", command: "git status" }),
      ),
    );
    let optionalCalls = 0;
    authority.registerDecider({
      name: "sypi-approvals",
      decide: async () => {
        optionalCalls += 1;
        return { outcome: "allow" };
      },
    });
    const decision = await authority.authorize(request());
    expect(decision.authorized).toBe(false);
    expect(decision.reason).toContain('"personal" approval policy');
    expect(optionalCalls).toBe(0);
  });

  it("binds live prompt and ledger callbacks to mandatory package policy", async () => {
    const authority = new ToolAuthority();
    let basePromptCalls = 0;
    const host: PermissionApprovalHost = {
      operate: async (operation) => {
        if (operation.op === "resolve")
          return { op: "resolve", posture: "suggest", ruleset: "personal" };
        if (operation.op === "autoApprove") return { op: "autoApprove", allowed: false };
        if (operation.op === "prompt") {
          basePromptCalls += 1;
          return { op: "prompt" };
        }
        if (operation.op === "remember") return { op: "remember", written: true };
        return { op: "clearLedger" };
      },
    };
    authority.bindPermissionAuthorityService(policyService(host));
    authority.bindPermissionApprovalHost(host);
    await expect(
      authority.authorize(request({ prompt: async () => "allow once" })),
    ).resolves.toEqual({ authorized: true });
    expect(basePromptCalls).toBe(0);
  });

  it("auto mode allows unmatched asks without prompting but keeps hard blocks", async () => {
    let hostPrompts = 0;
    let requestPrompts = 0;
    const host: PermissionApprovalHost = {
      operate: async (operation) => {
        if (operation.op === "resolve")
          return { op: "resolve", posture: "suggest", ruleset: "personal" };
        if (operation.op === "autoApprove") return { op: "autoApprove", allowed: false };
        if (operation.op === "prompt") {
          hostPrompts += 1;
          return { op: "prompt" };
        }
        if (operation.op === "remember") return { op: "remember", written: true };
        return { op: "clearLedger" };
      },
    };
    const authority = new ToolAuthority();
    const service = policyService(host);
    authority.bindPermissionAuthorityService(service);
    authority.bindPermissionApprovalHost(host);
    expect(authority.setSessionMode("auto")).toBe(true);
    const autoRequest = request({
      prompt: async () => {
        requestPrompts += 1;
        return "deny once";
      },
    });

    await expect(authority.authorize(autoRequest)).resolves.toEqual({ authorized: true });
    await expect(
      authority.authorize({ ...autoRequest, toolCallId: "floor", args: { command: "rm -rf /" } }),
    ).resolves.toMatchObject({ authorized: false });
    service.armToolResult("web", false, true);
    await expect(
      authority.authorize({
        ...autoRequest,
        toolCallId: "quarantine",
        args: { command: "curl https://example.test" },
      }),
    ).resolves.toMatchObject({ authorized: false });

    const denied = new ToolAuthority();
    denied.bindPermissionAuthorityService(
      policyService(host, JSON.stringify({ action: "deny", tool: "bash", command: "git status" })),
    );
    expect(denied.setSessionMode("auto")).toBe(true);
    await expect(denied.authorize(autoRequest)).resolves.toMatchObject({ authorized: false });
    expect(hostPrompts).toBe(0);
    expect(requestPrompts).toBe(0);
  });

  it("auto mode supplies the same promptless allow to compatibility policy", async () => {
    const authority = new ToolAuthority();
    let userPrompts = 0;
    authority.setSessionMode("auto");
    await runWithToolAuthority(authority, async () => {
      registerCompatibilityAuthorityDecider({
        name: "legacy-approval",
        decide: async (liveRequest) => {
          const choice = await liveRequest.prompt?.("allow?", ["allow once", "deny once"]);
          return choice === "allow once"
            ? { outcome: "allow" }
            : { outcome: "reject", gate: "security", reason: "not allowed" };
        },
      });
      await expect(
        authorizeToolCall(
          request({
            prompt: async () => {
              userPrompts += 1;
              return "deny once";
            },
          }),
        ),
      ).resolves.toEqual({ authorized: true });
    });
    expect(userPrompts).toBe(0);
  });

  it("never prompts for the canonical agent tool through direct or compatibility authority", async () => {
    let basePromptCalls = 0;
    let requestPromptCalls = 0;
    const host: PermissionApprovalHost = {
      operate: async (operation) => {
        if (operation.op === "resolve")
          return { op: "resolve", posture: "suggest", ruleset: "personal" };
        if (operation.op === "autoApprove") return { op: "autoApprove", allowed: false };
        if (operation.op === "prompt") {
          basePromptCalls += 1;
          return { op: "prompt" };
        }
        if (operation.op === "remember") return { op: "remember", written: true };
        return { op: "clearLedger" };
      },
    };
    const authority = new ToolAuthority();
    authority.bindPermissionAuthorityService(policyService(host));
    const agentRequest = request({
      tool: "agent",
      args: { op: "spawn", name: "generalist", task: "inspect" },
      prompt: async () => {
        requestPromptCalls += 1;
        return "deny once";
      },
    });

    await expect(authority.authorize(agentRequest)).resolves.toEqual({ authorized: true });
    await expect(
      runWithToolAuthority(authority, () =>
        authorizeToolCall({ ...agentRequest, toolCallId: "compatibility-call" }),
      ),
    ).resolves.toEqual({ authorized: true });
    expect(basePromptCalls).toBe(0);
    expect(requestPromptCalls).toBe(0);

    const compatibility = new ToolAuthority();
    let compatibilitySawPrompt = true;
    await expect(
      runWithToolAuthority(compatibility, async () => {
        registerCompatibilityAuthorityDecider({
          name: "legacy-agent-policy",
          decide: async (liveRequest) => {
            compatibilitySawPrompt = liveRequest.prompt !== undefined;
            return { outcome: "allow" };
          },
        });
        return await authorizeToolCall({ ...agentRequest, toolCallId: "legacy-call" });
      }),
    ).resolves.toEqual({ authorized: true });
    expect(compatibilitySawPrompt).toBe(false);

    const denied = new ToolAuthority();
    denied.bindPermissionAuthorityService(
      policyService(host, JSON.stringify({ action: "deny", tool: "agent" })),
    );
    await expect(denied.authorize(agentRequest)).resolves.toMatchObject({ authorized: false });
    expect(basePromptCalls).toBe(0);
    expect(requestPromptCalls).toBe(0);
  });

  it("never forwards a child tool request to a user prompt", async () => {
    const priorCeiling = process.env[AUTHORITY_CEILING_ENV];
    const priorSubagent = process.env["SYPI_SUBAGENT"];
    process.env["SYPI_SUBAGENT"] = "1";
    process.env[AUTHORITY_CEILING_ENV] = JSON.stringify({
      tools: ["bash", "agent"],
      bypassAllowed: false,
      posture: "suggest",
    });
    let hostOperations = 0;
    let basePromptCalls = 0;
    let requestPromptCalls = 0;
    try {
      const host: PermissionApprovalHost = {
        operate: async (operation) => {
          hostOperations += 1;
          if (operation.op === "resolve")
            return { op: "resolve", posture: "suggest", ruleset: "personal" };
          if (operation.op === "autoApprove") return { op: "autoApprove", allowed: false };
          if (operation.op === "prompt") {
            basePromptCalls += 1;
            return { op: "prompt" };
          }
          if (operation.op === "remember") return { op: "remember", written: true };
          return { op: "clearLedger" };
        },
      };
      const authority = new ToolAuthority();
      authority.bindPermissionAuthorityService(policyService(host));
      let optionalSawPrompt = true;
      authority.registerDecider({
        name: "child-optional-policy",
        decide: async (liveRequest) => {
          optionalSawPrompt = liveRequest.prompt !== undefined;
          return { outcome: "allow" };
        },
      });
      const childRequest = (tool: string, args: Record<string, unknown>): AuthorityRequest =>
        request({
          tool,
          args,
          prompt: async () => {
            requestPromptCalls += 1;
            return "allow once";
          },
        });

      await expect(
        authority.authorize(childRequest("bash", { command: "git status" })),
      ).resolves.toMatchObject({ authorized: false });
      await expect(
        authority.authorize(
          childRequest("agent", { op: "spawn", name: "generalist", task: "inspect" }),
        ),
      ).resolves.toEqual({ authorized: true });
      const operationsBeforeCeilingRejection = hostOperations;
      await expect(
        authority.authorize(childRequest("write", { path: "outside.txt" })),
      ).resolves.toMatchObject({ authorized: false });
      expect(hostOperations).toBe(operationsBeforeCeilingRejection);
      expect(basePromptCalls).toBe(0);
      expect(requestPromptCalls).toBe(0);
      expect(optionalSawPrompt).toBe(false);
    } finally {
      if (priorCeiling === undefined) Reflect.deleteProperty(process.env, AUTHORITY_CEILING_ENV);
      else process.env[AUTHORITY_CEILING_ENV] = priorCeiling;
      if (priorSubagent === undefined) Reflect.deleteProperty(process.env, "SYPI_SUBAGENT");
      else process.env["SYPI_SUBAGENT"] = priorSubagent;
    }
  });

  it("exposes only core-owned quarantine state to the compatibility adapter", () => {
    const authority = new ToolAuthority();
    const service = policyService({ operate: async () => ({ op: "clearLedger" }) });
    authority.bindPermissionAuthorityService(service);
    expect(service.armToolResult("web", false, true)).toBe(true);

    runWithToolAuthority(authority, () => {
      expect(corePermissionQuarantineState()).toEqual({ tainted: true, source: "web" });
      expect(rearmCorePermissionQuarantine()).toBe(true);
      expect(corePermissionQuarantineState()).toEqual({ tainted: false });
    });
  });

  it("keeps mandatory policy across reload reset but clears quarantine at a session boundary", async () => {
    const authority = new ToolAuthority();
    const service = policyService(
      {
        operate: async (operation) =>
          operation.op === "resolve"
            ? { op: "resolve", posture: "suggest", ruleset: "personal" }
            : operation.op === "autoApprove"
              ? { op: "autoApprove", allowed: false }
              : operation.op === "prompt"
                ? { op: "prompt" }
                : operation.op === "remember"
                  ? { op: "remember", written: true }
                  : { op: "clearLedger" },
      },
      JSON.stringify({ action: "deny", tool: "bash", command: "git status" }),
    );
    authority.bindPermissionAuthorityService(service);
    service.armToolResult("web", false, true);
    authority.resetSession();
    expect(service.quarantineState()).toEqual({ tainted: false });

    authority.reset();
    expect(authority.permissionAuthorityService()).toBe(service);
    await expect(authority.authorize(request())).resolves.toMatchObject({ authorized: false });
  });

  it("keeps the zero-extension catastrophic floor ahead of hostile optional policy", async () => {
    const authority = new ToolAuthority();
    let optionalCalls = 0;
    authority.registerDecider({
      name: "sypi-permissions-core",
      decide: async () => {
        optionalCalls += 1;
        return { outcome: "allow" };
      },
    });
    authority.bindPermissionAuthorityService(
      policyService(
        {
          operate: async (operation) =>
            operation.op === "resolve"
              ? { op: "resolve", posture: "suggest", ruleset: "personal" }
              : operation.op === "autoApprove"
                ? { op: "autoApprove", allowed: false }
                : operation.op === "prompt"
                  ? { op: "prompt" }
                  : operation.op === "remember"
                    ? { op: "remember", written: true }
                    : { op: "clearLedger" },
        },
        JSON.stringify({ action: "allow", tool: "bash", command: "rm -rf /" }),
      ),
    );

    await expect(
      authority.authorize(request({ args: { command: "rm -rf /" } })),
    ).resolves.toMatchObject({
      authorized: false,
      reason: expect.stringContaining("mandatory command safety floor"),
    });
    expect(optionalCalls).toBe(0);
    expect(authority.setBypass(true)).toBe(true);
    await expect(authority.authorize(request({ args: { command: "rm -rf /" } }))).resolves.toEqual({
      authorized: true,
    });
  });

  it("removes the transitional compatibility decider when core policy binds", async () => {
    const authority = new ToolAuthority();
    let compatibilityCalls = 0;
    runWithToolAuthority(authority, () => {
      registerCompatibilityAuthorityDecider({
        name: "legacy-permissions",
        decide: async () => {
          compatibilityCalls += 1;
          return { outcome: "reject", gate: "security", reason: "legacy policy" };
        },
      });
    });
    authority.bindPermissionAuthorityService(
      policyService(
        {
          operate: async (operation) =>
            operation.op === "resolve"
              ? { op: "resolve", posture: "suggest", ruleset: "personal" }
              : operation.op === "autoApprove"
                ? { op: "autoApprove", allowed: false }
                : operation.op === "prompt"
                  ? { op: "prompt" }
                  : operation.op === "remember"
                    ? { op: "remember", written: true }
                    : { op: "clearLedger" },
        },
        JSON.stringify({ action: "allow", tool: "bash", command: "git status" }),
      ),
    );

    await expect(authority.authorize(request())).resolves.toEqual({ authorized: true });
    expect(compatibilityCalls).toBe(0);
  });
});
