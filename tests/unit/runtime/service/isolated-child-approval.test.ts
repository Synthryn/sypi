import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { fixture, sessionAllow } from "./isolated-child.fixture.ts";

it("an isolated agent's command approval reaches the client, runs once in the copy, and is never allowed for the session", async () => {
  const f = await fixture();
  try {
    // An isolated child asks to run a command in its own copy.
    f.setChildCommand("allowed");
    const asked = await f.send("Use isolated child");
    expect(asked.raised).not.toHaveProperty("isolatedRoot");
    // The client's own strict decoder accepts what the runtime holds for the client.
    const state = await f.peer.getCommandState();
    expect(state.pendingApproval?.approvalId).toBe(asked.target["approvalId"]);
    expect(state.pendingApproval).not.toHaveProperty("isolatedRoot");

    const offers = await f.rpc("client.command.approval.offers.get", { target: asked.target });
    expect(offers["persistentUnavailableReason"]).toMatch(/always ask/u);
    const refused = await sessionAllow(f.call, asked.target, offers);
    expect(refused).toMatchObject({ kind: "response", error: { code: -32007 } });
    // Refused for the session, it is still waiting and answers once.
    expect((await f.peer.getCommandState()).pendingApproval?.approvalId).toBe(
      asked.target["approvalId"],
    );
    await f.rpc("client.command.approval.decide", { target: asked.target, decision: "allow-once" });
    expect(await asked.terminal).toMatchObject({ params: { status: "completed" } });

    const copy = (asked.raised["action"] as ControlObject)["cwd"] as string;
    expect(copy).not.toBe(f.workspaceDirectory);
    expect(readFileSync(join(copy, "allowed.txt"), "utf8")).toBe("ran");
    expect(existsSync(join(f.workspaceDirectory, "allowed.txt"))).toBe(false);

    // A denied command does not run.
    f.setChildCommand("denied");
    const second = await f.send("Use isolated child");
    await f.rpc("client.command.approval.decide", { target: second.target, decision: "deny" });
    expect(await second.terminal).toMatchObject({ params: { status: "completed" } });
    const secondCopy = (second.raised["action"] as ControlObject)["cwd"] as string;
    expect(existsSync(join(secondCopy, "denied.txt"))).toBe(false);

    // Control: the same route is allowed for a command in the workspace itself.
    const own = await f.send("Run directly");
    const ownOffers = await f.rpc("client.command.approval.offers.get", { target: own.target });
    expect(ownOffers["persistentUnavailableReason"]).toBeNull();
    const allowed = await sessionAllow(f.call, own.target, ownOffers);
    expect(allowed).toMatchObject({ kind: "response" });
    expect(allowed).not.toHaveProperty("error");
    expect(await own.terminal).toMatchObject({ params: { status: "completed" } });
    expect(readFileSync(join(f.workspaceDirectory, "direct.txt"), "utf8")).toBe("ran");
  } finally {
    await f.close();
  }
}, 60_000);
