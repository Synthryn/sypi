import { describe, expect, it } from "vitest";
import {
  answerApproval,
  type ApprovalDeps,
} from "../../../../apps/sypi/src/runtime/connect-shared.ts";
import { commandPatterns } from "../../../../apps/sypi/src/runtime/approval-patterns.ts";
import { createResync } from "../../../../apps/sypi/src/runtime/resync.ts";
import { StaleProfileReply } from "../../../../packages/client/src/remote-profile-peer/peer-state.ts";

const SUPERSEDED = "the approval kept changing while it was answered; look at it again";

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

function setup(offers: unknown[], unavailable: string | null = null, pending?: object) {
  const calls: unknown[][] = [];
  const displayed = { offers, persistentUnavailableReason: unavailable };
  const peer = {
    allowCommandForSession: async (...args: unknown[]) => void calls.push(["session", ...args]),
    getCommandApprovalOffers: async () => displayed,
    decideCommandApproval: async (...args: unknown[]) => void calls.push(["decide", ...args]),
    getApprovalOffers: async () => displayed,
    decideApproval: async (...args: unknown[]) => void calls.push(["decide", ...args]),
  };
  const deps = {
    peer,
    read: async () =>
      pending === undefined
        ? [{ pendingApproval: undefined }, command]
        : [{ pendingApproval: pending }],
    resync: async () => undefined,
    exclusive: <T>(selection: () => Promise<T>) => selection(),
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

  it("a chosen wide pattern is persisted through the runtime's offer for it, with its risk confirmed", async () => {
    const cwd = { kind: "exact", path: "." };
    const wide = {
      id: "wide-offer",
      selector: { family: "command", mode: "program-in-folder", executable: "git", cwd },
      scope: { kind: "workspace" },
      risk: "High risk",
      highRisk: true,
    };
    const positions = {
      id: "positions-offer",
      selector: {
        family: "command",
        mode: "positions",
        executable: "git",
        cwd,
        argv: [
          { kind: "literal", value: "add" },
          { kind: "workspace-path", pattern: { kind: "glob", path: "src/*" } },
        ],
      },
      scope: { kind: "workspace" },
      risk: "Runs code",
      highRisk: true,
    };
    const t = setup([wide, positions]);
    const [first, second] = commandPatterns({ offers: [wide, positions] as never });
    expect(first?.pattern.scope).toBe("git with any arguments, in the workspace folder");
    expect(second?.pattern.scope).toBe(
      "git add <src/*> (the <...> positions may be any path matching it), in the workspace folder",
    );
    expect(await answerApproval(t.deps, "c1", "always", "positions:0")).toEqual({ ok: true });
    expect(t.calls).toEqual([
      [
        "decide",
        target,
        "always-workspace",
        { displayed: t.displayed, offerId: "positions-offer", highRiskConfirmed: true },
      ],
    ]);
    expect(await answerApproval(t.deps, "c1", "always", "positions:9")).toMatchObject({
      ok: false,
    });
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

describe("answering a file approval with a change-by-change selection", () => {
  const file = { approvalId: "f1", path: "a.ts" };
  function fileSetup(reviewed: { digest: string; review: string } | Error) {
    const calls: unknown[][] = [];
    const peer = {
      reviewApproval: async (...args: unknown[]) => {
        calls.push(["review", ...args]);
        if (reviewed instanceof Error) throw reviewed;
        return reviewed;
      },
      decideApproval: async (...args: unknown[]) => void calls.push(["decide", ...args]),
    };
    const deps = {
      peer,
      read: async () => [{ pendingApproval: file }, undefined],
      resync: async () => undefined,
      exclusive: <T>(selection: () => Promise<T>) => selection(),
    } as unknown as ApprovalDeps;
    return { deps, calls };
  }
  const selection = { accepted: [0, 2], edits: [{ hunk: 2, text: "mine" }] };

  it("keeps the selection first and allows once with the digest the runtime named", async () => {
    const { deps, calls } = fileSetup({ digest: "sha256:abc", review: "applied 2 of 3" });
    expect(await answerApproval(deps, "f1", "once", undefined, selection)).toEqual({ ok: true });
    expect(calls).toEqual([
      ["review", file, selection],
      ["decide", file, "allow-once", undefined, "sha256:abc"],
    ]);
  });

  it("decides nothing when the runtime refuses the selection, and says why in its words", async () => {
    const { deps, calls } = fileSetup(new Error("the hunk selection does not match this change"));
    expect(await answerApproval(deps, "f1", "once", undefined, selection)).toEqual({
      ok: false,
      reason: "the hunk selection does not match this change",
    });
    expect(calls.map(([name]) => name)).toEqual(["review"]);
  });

  it("will not carry a selection into a lasting grant", async () => {
    const { deps, calls } = fileSetup({ digest: "d", review: "r" });
    expect(await answerApproval(deps, "f1", "always", undefined, selection)).toMatchObject({
      ok: false,
    });
    expect(calls).toEqual([]);
  });

  it("refuses session and wide lasting answers for other approvals in permission words", async () => {
    const pending = { approvalId: "w1" };
    const wide = setup([offer("wide", "exact", "workspace", true)], null, pending);
    const session = await answerApproval(wide.deps, "w1", "session");
    const always = await answerApproval(wide.deps, "w1", "always");
    expect([session, always]).toEqual([
      { ok: false, reason: "allowing for the session is only available for commands" },
      { ok: false, reason: "a lasting permission for this needs confirming in the full client" },
    ]);
    expect(wide.calls).toEqual([]);
  });
});

describe("answering an approval while the workspace is re-read", () => {
  // Two workspace reads in flight make the peer reject the older reply as superseded.
  function overlapping() {
    let inFlight = 0;
    let most = 0;
    const releases: (() => void)[] = [];
    const workspaceRead = async () => {
      most = Math.max(most, ++inFlight);
      await new Promise<void>((release) => releases.push(release));
      inFlight--;
      return [{ pendingApproval: undefined }, command] as const;
    };
    const { resync, exclusive } = createResync(async () => void (await workspaceRead()));
    const calls: unknown[][] = [];
    const deps = {
      peer: {
        allowCommandForSession: async (...args: unknown[]) => void calls.push(["session", ...args]),
      },
      read: workspaceRead,
      resync: async () => undefined,
      exclusive,
    } as unknown as ApprovalDeps;
    /** Lets every read through, those asked for later too, until `done` settles. */
    const releaseAll = async (done: Promise<unknown>) => {
      const pump = setInterval(() => releases.splice(0).forEach((release) => release()), 0);
      await done.finally(() => clearInterval(pump));
    };
    return { deps, resync, calls, releaseAll, most: () => most };
  }

  it("waits for a re-read already in flight before reading, so neither reply is superseded", async () => {
    const { deps, resync, calls, releaseAll, most } = overlapping();
    const reread = resync();
    const answered = answerApproval(deps, "c1", "session");
    await releaseAll(Promise.all([reread, answered]));
    expect(await answered).toEqual({ ok: true });
    await reread;
    expect(most()).toBe(1);
    expect(calls).toEqual([["session", target]]);
  });

  it("holds a re-read asked for during the answer's read until that read ends", async () => {
    const { deps, resync, releaseAll, most } = overlapping();
    const answered = answerApproval(deps, "c1", "session");
    await new Promise((next) => setTimeout(next, 0));
    const reread = resync();
    await releaseAll(Promise.all([reread, answered]));
    expect(await answered).toEqual({ ok: true });
    await reread;
    expect(most()).toBe(1);
  });
});

describe("answering an approval whose read another profile call supersedes", () => {
  /** A command approval whose fresh read is superseded `times` times before it is answered. */
  function superseded(times: number) {
    const fixture = setup([]);
    let reads = 0;
    const deps = {
      ...fixture.deps,
      read: async () => {
        reads++;
        if (reads <= times) throw new StaleProfileReply();
        return [{ pendingApproval: undefined }, command];
      },
    } as unknown as ApprovalDeps;
    return { deps, calls: fixture.calls, reads: () => reads };
  }

  it("reads again and answers the approval", async () => {
    const f = superseded(2);
    expect(await answerApproval(f.deps, "c1", "once")).toEqual({ ok: true });
    expect(f.reads()).toBe(3);
    expect(f.calls).toEqual([["decide", target, "allow-once"]]);
  });

  it("gives up after a bounded number of reads, in plain words, deciding nothing", async () => {
    const f = superseded(Number.POSITIVE_INFINITY);
    const answer = await answerApproval(f.deps, "c1", "once");
    expect(answer).toEqual({ ok: false, reason: SUPERSEDED });
    expect(f.reads()).toBe(5);
    expect(f.calls).toEqual([]);
  });

  it("sends a superseded decision once and refuses in plain words", async () => {
    const f = setup([]);
    let decisions = 0;
    const deps = {
      ...f.deps,
      peer: {
        decideCommandApproval: async () => {
          decisions++;
          throw new StaleProfileReply();
        },
      },
    } as unknown as ApprovalDeps;
    expect(await answerApproval(deps, "c1", "deny")).toEqual({ ok: false, reason: SUPERSEDED });
    expect(decisions).toBe(1);
  });
});
