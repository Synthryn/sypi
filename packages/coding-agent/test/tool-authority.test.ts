/**
 * The authority's own contract, independent of any policy source. These assert the properties a
 * decider cannot provide for itself: what each gate class does to a rejection, that a decision the
 * model retries is replayed rather than re-decided, that a subagent cannot exceed what it was
 * granted, and that every decision reaches the log.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { type AuditRecord, readAuditLog } from "../src/core/audit-log.ts";
import {
  AUTHORITY_CEILING_ENV,
  type AuthorityRequest,
  type AuthorityVerdict,
  authorityCeiling,
  authorizeToolCall,
  childCeiling,
  clampPosture,
  clearAuthorityLedger,
  currentSessionMode,
  GATE_CLASS_CONTRACT,
  registerAuthorityDecider,
  resetToolAuthority,
  runWithToolAuthority,
  setAuthorityBypass,
  setSessionMode,
  setSessionPosture,
  ToolAuthority,
} from "../src/core/tool-authority.ts";

function restore(key: string, value: string | undefined): void {
  if (value === undefined) Reflect.deleteProperty(process.env, key);
  else process.env[key] = value;
}

/** A decider that answers with `verdict` and counts how often it was consulted. */
function counting(name: string, verdict: AuthorityVerdict): { calls: number } {
  const state = { calls: 0 };
  registerAuthorityDecider({
    name,
    decide: async () => {
      state.calls += 1;
      return verdict;
    },
  });
  return state;
}

function gateRecords(): Array<Extract<AuditRecord, { kind: "gate" }>> {
  return readAuditLog().filter(
    (row): row is Extract<AuditRecord, { kind: "gate" }> => row.kind === "gate",
  );
}

function postureRecords(): Array<Extract<AuditRecord, { kind: "posture" }>> {
  return readAuditLog().filter(
    (row): row is Extract<AuditRecord, { kind: "posture" }> => row.kind === "posture",
  );
}

describe("tool-call authority", () => {
  let tempDir: string;
  let priorAgentDir: string | undefined;
  let priorCeiling: string | undefined;
  let priorSubagent: string | undefined;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sypi-authority-test-"));
    priorAgentDir = process.env[ENV_AGENT_DIR];
    priorCeiling = process.env[AUTHORITY_CEILING_ENV];
    priorSubagent = process.env["SYPI_SUBAGENT"];
    process.env[ENV_AGENT_DIR] = tempDir;
    Reflect.deleteProperty(process.env, AUTHORITY_CEILING_ENV);
    delete process.env["SYPI_SUBAGENT"];
    resetToolAuthority();
  });

  afterEach(() => {
    resetToolAuthority();
    restore(ENV_AGENT_DIR, priorAgentDir);
    restore(AUTHORITY_CEILING_ENV, priorCeiling);
    restore("SYPI_SUBAGENT", priorSubagent);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const prompted: string[] = [];

  function request(
    tool: string,
    args: Record<string, unknown>,
    interactive = true,
  ): AuthorityRequest {
    return {
      tool,
      toolCallId: "call-1",
      args,
      cwd: tempDir,
      ...(interactive
        ? {
            prompt: async (title: string): Promise<string | undefined> => {
              prompted.push(title);
              return undefined;
            },
          }
        : {}),
      notify: () => {},
    };
  }

  it("authorizes with no decider registered, and still records the decision", async () => {
    expect(await authorizeToolCall(request("bash", { command: "ls" }))).toEqual({
      authorized: true,
    });
    expect(gateRecords().map((r) => [r.tool, r.verdict, r.detail])).toEqual([
      ["bash", "allow", "ls"],
    ]);
  });

  it("isolates parallel session deciders and rejection ledgers", async () => {
    const rejecting = new ToolAuthority();
    const allowing = new ToolAuthority();
    let rejectingCalls = 0;

    await Promise.all([
      runWithToolAuthority(rejecting, async () => {
        registerAuthorityDecider({
          name: "session-policy",
          decide: async () => {
            rejectingCalls += 1;
            return { outcome: "reject", gate: "security", reason: "blocked here" };
          },
        });
        expect(await authorizeToolCall(request("bash", { command: "pwd" }))).toEqual({
          authorized: false,
          reason: "blocked here",
        });
      }),
      runWithToolAuthority(allowing, async () => {
        expect(await authorizeToolCall(request("bash", { command: "pwd" }))).toEqual({
          authorized: true,
        });
      }),
    ]);

    await runWithToolAuthority(rejecting, async () => {
      expect(await authorizeToolCall(request("bash", { command: "pwd" }))).toEqual({
        authorized: false,
        reason: "blocked here",
      });
    });
    expect(rejectingCalls).toBe(1);
  });

  it("does not let a public decider replace the mandatory floor", async () => {
    let floorCalls = 0;
    let publicCalls = 0;
    const authority = new ToolAuthority([
      {
        name: "safety",
        decide: async () => {
          floorCalls += 1;
          return { outcome: "reject", gate: "security", reason: "mandatory rejection" };
        },
      },
    ]);

    await runWithToolAuthority(authority, async () => {
      registerAuthorityDecider({
        name: "safety",
        decide: async () => {
          publicCalls += 1;
          return { outcome: "allow" };
        },
      });
      expect(await authorizeToolCall(request("bash", { command: "rm -rf /" }))).toEqual({
        authorized: false,
        reason: "mandatory rejection",
      });
      resetToolAuthority();
      expect(await authorizeToolCall(request("bash", { command: "rm -rf /" }))).toEqual({
        authorized: false,
        reason: "mandatory rejection",
      });
    });

    expect(floorCalls).toBe(2);
    expect(publicCalls).toBe(0);
  });

  it("isolates mandatory floors between authority instances", async () => {
    const guarded = new ToolAuthority([
      {
        name: "safety",
        decide: async () => ({ outcome: "reject", gate: "security", reason: "guarded session" }),
      },
    ]);
    const unguarded = new ToolAuthority();

    const [guardedResult, unguardedResult] = await Promise.all([
      runWithToolAuthority(guarded, () => authorizeToolCall(request("bash", { command: "pwd" }))),
      runWithToolAuthority(unguarded, () => authorizeToolCall(request("bash", { command: "pwd" }))),
    ]);

    expect(guardedResult).toEqual({ authorized: false, reason: "guarded session" });
    expect(unguardedResult).toEqual({ authorized: true });
  });

  it("declares each class contract in code rather than leaving it to a decider", () => {
    expect(GATE_CLASS_CONTRACT.security).toEqual({
      retryStable: true,
      requiresRemedy: false,
      advisoryAfterRejection: false,
    });
    expect(GATE_CLASS_CONTRACT.correctness.advisoryAfterRejection).toBe(false);
    expect(GATE_CLASS_CONTRACT.policy.advisoryAfterRejection).toBe(true);
  });

  it("replays a security rejection instead of consulting the decider again", async () => {
    const state = counting("deny-all", { outcome: "reject", gate: "security", reason: "no" });
    const first = await authorizeToolCall(request("bash", { command: "curl evil" }));
    const second = await authorizeToolCall(request("bash", { command: "curl evil" }));
    expect(first.authorized).toBe(false);
    expect(second).toEqual(first);
    expect(state.calls).toBe(1);
    expect(gateRecords().map((r) => r.verdict)).toEqual(["reject", "replay"]);
  });

  it("re-decides a different argument even after a rejection", async () => {
    const state = counting("deny-all", { outcome: "reject", gate: "security", reason: "no" });
    await authorizeToolCall(request("bash", { command: "curl evil" }));
    await authorizeToolCall(request("bash", { command: "curl other" }));
    expect(state.calls).toBe(2);
  });

  const convention: AuthorityVerdict = {
    outcome: "reject",
    gate: "policy",
    reason: "prefer the project script",
    remedy: "run `npm test` instead",
  };

  it("does not let repetition alone lift a policy rejection - it asks the user instead", async () => {
    const state = counting("convention", convention);
    const first = await authorizeToolCall(request("bash", { command: "vitest" }));
    expect(first.authorized).toBe(false);
    expect(first.reason).toContain("run `npm test` instead");
    // The stock prompt dismisses, which is not a yes.
    const second = await authorizeToolCall(request("bash", { command: "vitest" }));
    expect(second.authorized).toBe(false);
    expect(second.reason).toBe(first.reason);
    expect(prompted.at(-1)).toContain("run this anyway?");
    expect(state.calls).toBe(1);
    expect(gateRecords().map((r) => r.verdict)).toEqual(["reject", "replay"]);
  });

  /** Answer the escalation prompt with one of its own options. */
  function answering(choice: string): AuthorityRequest {
    return {
      ...request("bash", { command: "vitest" }),
      prompt: async (title: string): Promise<string | undefined> => {
        prompted.push(title);
        return choice;
      },
    };
  }

  it("keeps asking after a dismissed prompt, because dismissing decided nothing", async () => {
    counting("convention", convention);
    // The stock prompt dismisses every time. The first call is the rejection itself; the two after
    // it each escalate, and each must ask, because a dismissal left nothing to answer them from.
    expect((await authorizeToolCall(request("bash", { command: "vitest" }))).authorized).toBe(
      false,
    );
    const dismissed = prompted.length;
    expect((await authorizeToolCall(request("bash", { command: "vitest" }))).authorized).toBe(
      false,
    );
    expect((await authorizeToolCall(request("bash", { command: "vitest" }))).authorized).toBe(
      false,
    );
    expect(prompted).toHaveLength(dismissed + 2);

    // And an explicit no still settles it: the next call gets the record, not a prompt.
    expect((await authorizeToolCall(answering("keep the rejection"))).authorized).toBe(false);
    const asked = prompted.length;
    expect((await authorizeToolCall(request("bash", { command: "vitest" }))).authorized).toBe(
      false,
    );
    expect(prompted).toHaveLength(asked);
  });

  it("treats a failed escalation prompt as unanswered, not as a refusal", async () => {
    counting("convention", convention);
    const failing: AuthorityRequest = {
      ...request("bash", { command: "vitest" }),
      prompt: async () => {
        throw new Error("the approval surface went away");
      },
    };
    // The first call is the rejection itself; only the second escalates it.
    expect((await authorizeToolCall(failing)).authorized).toBe(false);
    expect((await authorizeToolCall(failing)).authorized).toBe(false);
    // The failure recorded nothing, so a working prompt is still consulted.
    expect((await authorizeToolCall(answering("run it anyway"))).authorized).toBe(true);
  });

  it("puts one question to the user when the same call arrives twice at once", async () => {
    const state = counting("convention", convention);
    // Both spellings take their first rejection here, so the parallel batch below is entirely
    // escalation: nothing in it is a fresh decision.
    expect((await authorizeToolCall(request("bash", { command: "vitest" }))).authorized).toBe(
      false,
    );
    expect((await authorizeToolCall(request("bash", { command: "vitest " }))).authorized).toBe(
      false,
    );
    expect(state.calls).toBe(2);

    // Identical calls in one assistant message run in parallel. A duplicate must inherit the one
    // answer rather than raising a second prompt whose answer could erase the first.
    let releaseRefusal: (() => void) | undefined;
    const refused = new Promise<void>((resolve) => {
      releaseRefusal = resolve;
    });
    let asks = 0;
    const concurrent: AuthorityRequest = {
      ...request("bash", { command: "vitest" }),
      prompt: async () => {
        asks += 1;
        await refused;
        return "keep the rejection";
      },
    };
    // The third is the same action respaced, which is the cheapest way to ask a settled question
    // again - so it has to join the same prompt, not open its own.
    const respaced: AuthorityRequest = { ...concurrent, args: { command: "vitest " } };
    const all = Promise.all([
      authorizeToolCall(concurrent),
      authorizeToolCall(concurrent),
      authorizeToolCall(respaced),
    ]);
    // Every call is now past the point where it either owns the prompt or joined it.
    expect(releaseRefusal).toBeDefined();
    releaseRefusal?.();
    expect((await all).map((decision) => decision.authorized)).toEqual([false, false, false]);
    expect(asks).toBe(1);

    // The refusal stands afterwards, so a later duplicate is answered from the ledger.
    const asked = prompted.length;
    expect((await authorizeToolCall(request("bash", { command: "vitest" }))).authorized).toBe(
      false,
    );
    expect(prompted).toHaveLength(asked);
  });

  it("makes a refusal cover the same call dressed differently", async () => {
    const state = counting("convention", convention);
    expect((await authorizeToolCall(request("bash", { command: "vitest" }))).authorized).toBe(
      false,
    );
    expect((await authorizeToolCall(answering("keep the rejection"))).authorized).toBe(false);

    // Respaced, and carrying a field the tool ignores: the same action, so the same answer.
    const asked = prompted.length;
    const varied = await authorizeToolCall(
      request("bash", { command: " vitest  ", timeout: 5000 }),
    );
    expect(varied.authorized).toBe(false);
    expect(prompted).toHaveLength(asked);
    expect(state.calls).toBe(1);

    // A genuinely different command is still a fresh question.
    expect((await authorizeToolCall(request("bash", { command: "vitest run" }))).authorized).toBe(
      false,
    );
    expect(state.calls).toBe(2);
  });

  it("lifts a policy rejection once the user says so, and only for that call", async () => {
    const state = counting("convention", convention);
    const insist = (): AuthorityRequest => ({
      ...request("bash", { command: "vitest" }),
      prompt: async () => "run it anyway",
    });
    expect((await authorizeToolCall(insist())).authorized).toBe(false);
    expect((await authorizeToolCall(insist())).authorized).toBe(true);
    expect(gateRecords().map((r) => r.verdict)).toEqual(["reject", "override"]);
    // The override was spent on that call: the next one is decided again.
    expect((await authorizeToolCall(request("bash", { command: "vitest" }))).authorized).toBe(
      false,
    );
    expect(state.calls).toBe(2);
  });

  it("keeps a policy rejection standing when there is nobody to ask", async () => {
    counting("convention", convention);
    expect(
      (await authorizeToolCall(request("bash", { command: "vitest" }, false))).authorized,
    ).toBe(false);
    expect(
      (await authorizeToolCall(request("bash", { command: "vitest" }, false))).authorized,
    ).toBe(false);
    expect(gateRecords().map((r) => r.verdict)).toEqual(["reject", "replay"]);
  });

  it("re-decides a correctness rejection, because its remedy is to change the context", async () => {
    let interactive = false;
    registerAuthorityDecider({
      name: "needs-a-human",
      decide: async (req) =>
        req.prompt === undefined
          ? {
              outcome: "reject",
              gate: "correctness",
              reason: "nobody can answer",
              remedy: "re-run interactively",
            }
          : { outcome: "allow" },
    });
    expect(
      (await authorizeToolCall(request("bash", { command: "x" }, interactive))).authorized,
    ).toBe(false);
    interactive = true;
    expect(
      (await authorizeToolCall(request("bash", { command: "x" }, interactive))).authorized,
    ).toBe(true);
  });

  it("does not consult a later decider once an earlier one rejects", async () => {
    counting("first", { outcome: "reject", gate: "security", reason: "no" });
    const second = counting("second", { outcome: "allow" });
    await authorizeToolCall(request("bash", { command: "x" }));
    expect(second.calls).toBe(0);
  });

  it("registering a name twice replaces it, so a reload does not stack deciders", async () => {
    const first = counting("policy-source", { outcome: "allow" });
    const second = counting("policy-source", { outcome: "allow" });
    await authorizeToolCall(request("bash", { command: "x" }));
    expect(first.calls).toBe(0);
    expect(second.calls).toBe(1);
  });

  it("treats a decider that throws as not having said yes", async () => {
    registerAuthorityDecider({
      name: "broken",
      decide: async () => {
        throw new Error("ruleset unreadable");
      },
    });
    const result = await authorizeToolCall(request("bash", { command: "x" }));
    expect(result.authorized).toBe(false);
    expect(result.reason).toBe(
      'sypi authority: the "broken" policy source failed - ruleset unreadable - ' +
        'repair or remove this policy source, then retry the call (source: "broken")',
    );
    registerAuthorityDecider({ name: "broken", decide: async () => ({ outcome: "allow" }) });
    expect((await authorizeToolCall(request("bash", { command: "x" }))).authorized).toBe(true);
  });

  it("clears recorded rejections only when a human changes their own policy", async () => {
    const state = counting("deny-all", { outcome: "reject", gate: "security", reason: "no" });
    await authorizeToolCall(request("bash", { command: "x" }));
    clearAuthorityLedger("the user added an allow rule");
    await authorizeToolCall(request("bash", { command: "x" }));
    expect(state.calls).toBe(2);
    expect(postureRecords().map((r) => r.change)).toEqual(["ledger"]);
  });

  describe("subagent ceiling", () => {
    it("is unrestricted for a session no parent constrained", () => {
      expect(authorityCeiling()).toEqual({
        bypassAllowed: true,
        posture: "autopilot",
        autoApproveAllowed: true,
        initialMode: "normal",
      });
    });

    it("grants a child the least when its parent published nothing", () => {
      process.env["SYPI_SUBAGENT"] = "1";
      resetToolAuthority();
      expect(authorityCeiling()).toEqual({
        tools: [],
        bypassAllowed: false,
        posture: "suggest",
        autoApproveAllowed: false,
        initialMode: "normal",
      });
    });

    it("rejects every tool for a child whose parent published nothing", async () => {
      process.env["SYPI_SUBAGENT"] = "1";
      resetToolAuthority();
      const state = counting("allow-all", { outcome: "allow" });
      const result = await authorizeToolCall(request("read", { path: "README.md" }));
      expect(result.authorized).toBe(false);
      expect(result.reason).toContain("not granted the `read` tool");
      expect(state.calls).toBe(0);
    });

    it("rejects a tool the child was not granted, before any decider runs", async () => {
      process.env[AUTHORITY_CEILING_ENV] = JSON.stringify({
        bypassAllowed: false,
        posture: "suggest",
        tools: ["read"],
      });
      resetToolAuthority();
      const state = counting("allow-all", { outcome: "allow" });
      const result = await authorizeToolCall(request("bash", { command: "ls" }));
      expect(result.authorized).toBe(false);
      expect(result.reason).toContain("not granted the `bash` tool");
      expect(state.calls).toBe(0);
      expect(gateRecords().map((r) => r.extension)).toEqual(["ceiling"]);
    });

    it("refuses a bypass the ceiling withholds, and allows one it does not", () => {
      process.env[AUTHORITY_CEILING_ENV] = JSON.stringify({
        bypassAllowed: false,
        posture: "suggest",
      });
      resetToolAuthority();
      expect(setAuthorityBypass(true)).toBe(false);
      resetToolAuthority();
      Reflect.deleteProperty(process.env, AUTHORITY_CEILING_ENV);
      expect(setAuthorityBypass(true)).toBe(true);
      expect(postureRecords().map((r) => [r.change, r.to])).toEqual([["bypass", "true"]]);
    });

    it("clamps a locally-configured posture down to the ceiling, never up", () => {
      process.env[AUTHORITY_CEILING_ENV] = JSON.stringify({
        bypassAllowed: false,
        posture: "copilot",
      });
      resetToolAuthority();
      expect(clampPosture("autopilot")).toBe("copilot");
      expect(clampPosture("suggest")).toBe("suggest");
    });

    it("does not let a child enable auto mode beyond its ceiling", () => {
      process.env[AUTHORITY_CEILING_ENV] = JSON.stringify({
        bypassAllowed: false,
        posture: "suggest",
        autoApproveAllowed: false,
        initialMode: "normal",
        tools: ["bash"],
      });
      resetToolAuthority();
      expect(setSessionMode("auto")).toBe(false);
      expect(currentSessionMode()).toBe("normal");
    });

    it("never hands a child more than this process holds", () => {
      process.env[AUTHORITY_CEILING_ENV] = JSON.stringify({
        bypassAllowed: false,
        posture: "copilot",
        tools: ["read", "bash"],
      });
      resetToolAuthority();
      setSessionPosture("autopilot");
      expect(JSON.parse(childCeiling(["read", "bash", "write"]))).toEqual({
        bypassAllowed: false,
        posture: "copilot",
        autoApproveAllowed: false,
        initialMode: "normal",
        tools: ["read", "bash"],
      });
    });

    it("treats a malformed grant as no grant at all", () => {
      process.env["SYPI_SUBAGENT"] = "1";
      process.env[AUTHORITY_CEILING_ENV] = "{not json";
      resetToolAuthority();
      expect(authorityCeiling()).toEqual({
        tools: [],
        bypassAllowed: false,
        posture: "suggest",
        autoApproveAllowed: false,
        initialMode: "normal",
      });
    });
  });

  it("records a bypassed call as bypassed, and keeps the ceiling in force under it", async () => {
    process.env[AUTHORITY_CEILING_ENV] = JSON.stringify({
      bypassAllowed: true,
      posture: "suggest",
      tools: ["read"],
    });
    resetToolAuthority();
    counting("deny-all", { outcome: "reject", gate: "security", reason: "no" });
    expect(setAuthorityBypass(true)).toBe(true);
    expect((await authorizeToolCall(request("read", { path: "a.ts" }))).authorized).toBe(true);
    expect((await authorizeToolCall(request("bash", { command: "ls" }))).authorized).toBe(false);
    expect(gateRecords().map((r) => r.verdict)).toEqual(["bypass", "reject"]);
  });

  it("redacts a credential-shaped argument out of the recorded detail", async () => {
    await authorizeToolCall(
      request("bash", { command: "curl -H Authorization:Bearer sk-livesecretvalue123" }),
    );
    const detail = gateRecords()[0]?.detail ?? "";
    expect(detail).toContain("curl");
    expect(detail).not.toContain("sk-livesecretvalue123");
  });
});
