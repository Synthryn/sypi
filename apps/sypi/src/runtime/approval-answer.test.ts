import { describe, expect, it } from "vitest";
import { answerApproval, type ApprovalDeps } from "./connect-shared.ts";

const command = {
  approvalId: "c1",
  callId: "call-1",
  execution: { profileId: "p", runId: "r", generation: "g", configRevision: "v" },
  bindings: { decision: "binding-1" },
};
const target = {
  approvalId: "c1",
  callId: "call-1",
  execution: command.execution,
  binding: "binding-1",
};

function offer(id: string, mode: string, scope: string, highRisk = false) {
  return { id, selector: { family: "command", mode }, scope: { kind: scope }, highRisk };
}

function setup(offers: unknown[], unavailable: string | null = null) {
  const calls: unknown[][] = [];
  const displayed = { offers, persistentUnavailableReason: unavailable };
  const peer = {
    allowCommandForSession: async (...args: unknown[]) => void calls.push(["session", ...args]),
    getCommandApprovalOffers: async () => displayed,
    decideCommandApproval: async (...args: unknown[]) => void calls.push(["decide", ...args]),
  };
  const deps = {
    peer,
    read: async () => [{ pendingApproval: undefined }, command],
    resync: async () => undefined,
  } as unknown as ApprovalDeps;
  return { deps, calls, displayed };
}

describe("answering a command approval", () => {
  it("allows the exact command for the session through the runtime's session route", async () => {
    const { deps, calls } = setup([]);
    expect(await answerApproval(deps, "c1", "session")).toEqual({ ok: true });
    expect(calls).toEqual([["session", target]]);
  });

  it("always allow takes only the exact, low-risk, workspace-scoped offer", async () => {
    const { deps, calls, displayed } = setup([
      offer("wide", "program-in-folder", "workspace", true),
      offer("everywhere", "exact", "all-workspaces", true),
      offer("exact", "exact", "workspace"),
    ]);
    expect(await answerApproval(deps, "c1", "always")).toEqual({ ok: true });
    expect(calls).toEqual([
      [
        "decide",
        target,
        "always-workspace",
        { displayed, offerId: "exact", highRiskConfirmed: false },
      ],
    ]);
  });

  it("refuses with the runtime's reason when a lasting grant is unavailable, and when no exact offer exists", async () => {
    const opaque = setup([offer("exact", "exact", "workspace")], "arguments are redacted");
    expect(await answerApproval(opaque.deps, "c1", "always")).toEqual({
      ok: false,
      reason: "arguments are redacted",
    });
    const wide = setup([offer("wide", "program-in-folder", "workspace", true)]);
    expect(await answerApproval(wide.deps, "c1", "always")).toMatchObject({ ok: false });
    expect(opaque.calls.concat(wide.calls)).toEqual([]);
  });

  it("once and deny still decide plainly", async () => {
    const { deps, calls } = setup([]);
    await answerApproval(deps, "c1", "once");
    await answerApproval(deps, "c1", "deny");
    expect(calls).toEqual([
      ["decide", target, "allow-once"],
      ["decide", target, "deny"],
    ]);
  });
});
