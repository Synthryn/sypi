import { describe, expect, it } from "vitest";
import { peerMcpContext } from "../../../../apps/sypi/src/runtime/mcp-context-peer.ts";
import type { McpConsent } from "../../../../apps/sypi/src/runtime/mcp-context.ts";

type Approval = { operationId: string; execution: { profileId: string } } & Record<string, unknown>;

/** A peer that records what it is asked and lets the test raise approvals while an operation runs. */
function fakePeer(options: { profile: { current: string | undefined } }) {
  const calls: string[] = [];
  let approve: ((approval: Approval) => void) | undefined;
  let finish: (() => void) | undefined;
  const peer = {
    getMcpSettings: () =>
      Promise.resolve({
        servers: {
          mine: {
            source: "profile",
            definition: { enabled: true, promptCommands: { review: "review-prompt" } },
          },
          off: { source: "profile", definition: { enabled: false, promptCommands: { x: "x" } } },
          global: { source: "global", definition: { enabled: true, promptCommands: { y: "y" } } },
        },
      }),
    pageMcpContexts: (_profile: string, _server: string, cursor?: string) =>
      Promise.resolve({
        entries: [
          { reference: "r1", family: "resources", target: "file:///a", descriptor: { name: "A" } },
          {
            reference: "r2",
            family: "prompts",
            target: "p",
            descriptor: { title: "Review", name: "p" },
          },
        ],
        ...(cursor === undefined ? { nextCursor: "more" } : {}),
      }),
    onMcpContextApproval: (listener: (approval: Approval) => void) => {
      approve = listener;
      return () => {
        approve = undefined;
      };
    },
    invokeMcpContext: () =>
      new Promise((resolve) => {
        finish = () => resolve({ status: "completed", reference: {} });
      }),
    getMcpContextApprovalOffers: () =>
      Promise.resolve({
        defaultOfferId: "once",
        offers: [{ id: "once", scope: { kind: "workspace" }, risk: "reads", highRisk: false }],
      }),
    decideMcpContextApproval: () => {
      calls.push("decide");
      return Promise.resolve();
    },
    getMcpContextOriginal: (reference: { operationId: string }, offset: number) => {
      calls.push(`original:${reference.operationId}:${offset}`);
      return Promise.resolve({
        status: "available",
        text: "stored",
        offset,
        truncated: false,
        totalBytes: 6,
        origin: { serverId: "mine" },
      });
    },
    cancelMcpContext: () => Promise.resolve(),
  };
  return {
    peer: peer as never,
    calls,
    raise: (approval: Approval) => approve?.(approval),
    finish: () => finish?.(),
    profile: () => options.profile.current,
  };
}

const approval = (operationId: string, profileId: string): Approval => ({
  operationId,
  execution: { profileId },
  operation: "resource.read",
  target: "t",
  serverId: "mine",
  arguments: {},
});

describe("MCP context over the runtime's peer", () => {
  it("maps only the enabled profile servers' prompt commands", async () => {
    const f = fakePeer({ profile: { current: "p1" } });
    const source = peerMcpContext(f.peer, f.profile);
    expect(await source.mappings()).toEqual({
      ok: true,
      commands: [{ serverId: "mine", command: "review", prompt: "review-prompt" }],
    });
    const none = peerMcpContext(f.peer, () => undefined);
    expect(await none.mappings()).toEqual({ ok: false, reason: "no profile is open" });
  });

  it("lists advertised contexts by their own title, with the cursor of the next page", async () => {
    const f = fakePeer({ profile: { current: "p1" } });
    const page = await peerMcpContext(f.peer, f.profile).page("mine");
    expect(page).toEqual({
      ok: true,
      items: [
        { reference: "r1", family: "resource", name: "A" },
        { reference: "r2", family: "prompt", name: "Review" },
      ],
      next: "more",
    });
  });

  it("shows consent for its own operation only, and refuses an answer after the profile moved", async () => {
    const holder = { current: "p1" as string | undefined };
    const f = fakePeer({ profile: holder });
    const source = peerMcpContext(f.peer, f.profile);
    const seen: McpConsent[] = [];
    const done = source.invoke(
      { operationId: "op-1", serverId: "mine", reference: "r1", arguments: {} },
      (consent) => seen.push(consent),
    );
    f.raise(approval("someone-else", "p1"));
    f.raise(approval("op-1", "other-profile"));
    expect(seen).toHaveLength(0);
    f.raise(approval("op-1", "p1"));
    expect(seen).toHaveLength(1);
    expect(await seen[0]?.offers()).toMatchObject({ ok: true, defaultId: "once" });
    holder.current = "p2";
    expect(await seen[0]?.decide("allow-once", "once", false)).toEqual({
      ok: false,
      reason: "the profile changed",
    });
    expect(f.calls).not.toContain("decide");
    f.finish();
    expect(await done).toMatchObject({ status: "completed" });
  });

  it("reads stored output back only for the profile that stored it", async () => {
    const holder = { current: "p1" as string | undefined };
    const f = fakePeer({ profile: holder });
    const source = peerMcpContext(f.peer, f.profile);
    expect(await source.original("never-ran", 0)).toEqual({ status: "unavailable" });
    const run = source.invoke(
      { operationId: "op-2", serverId: "mine", reference: "r1", arguments: {} },
      () => undefined,
    );
    f.finish();
    await run;
    expect(await source.original("op-2", 0)).toMatchObject({ status: "available", text: "stored" });
    holder.current = "p2";
    expect(await source.original("op-2", 0)).toEqual({ status: "unavailable" });
    expect(f.calls).toEqual(["original:op-2:0"]);
  });
});
