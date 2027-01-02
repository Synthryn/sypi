import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type * as Journal from "../../../../packages/runtime/src/storage/journal.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { toolSelector } from "../../../helpers/plugin-tools.ts";
import { notification } from "../../../helpers/service-provider-rpc.ts";
import { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import { fixture } from "./isolated-child.fixture.ts";

// A subagent waits for an approval while a stop, a revoke or an answer arrives, and another one
// before the journal has replied to the first. The approval keeps the decision that came first.

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

// The real journal. While `arm` holds, its reply to the first decision waits for `release`;
// while `broken` holds it saves no decision.
const reply = vi.hoisted(() => {
  const state = {
    armed: false,
    broken: false,
    decided: gate(),
    release: gate(),
    revoked: gate(),
    arm: () => {
      state.armed = true;
      state.decided = gate();
      state.release = gate();
      state.revoked = gate();
    },
  };
  return state;
});
vi.mock("../../../../packages/runtime/src/storage/journal.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof Journal>();
  return {
    ...actual,
    openJournal: async (path: string) => {
      const journal = await actual.openJournal(path);
      const resolve = journal.resolveApproval.bind(journal);
      journal.resolveApproval = async (input) => {
        if (reply.broken) throw new Error("disk I/O error");
        const receipt = resolve(input);
        if (reply.armed) {
          reply.armed = false;
          await receipt;
          reply.decided.resolve();
          await reply.release.promise;
        }
        return receipt;
      };
      const revoke = journal.grants.revoke.bind(journal.grants);
      journal.grants.revoke = async (input) => {
        const authority = await revoke(input);
        reply.revoked.resolve();
        return authority;
      };
      return journal;
    },
  };
});

type Fixture = Awaited<ReturnType<typeof fixture>>;

/** Starts the subagent as a package's slash command does: the turn itself waits for it. */
async function delegate(f: Fixture) {
  let start!: NonNullable<Parameters<PluginCommandDispatcher["invoke"]>[4]>;
  // No package command runs here; what the runtime hands one to delegate with is the real thing.
  const invoke = vi
    .spyOn(PluginCommandDispatcher.prototype, "invoke")
    .mockImplementation((...args) => {
      start = args[4] as typeof start;
      return {
        operationId: "operation",
        invocationId: "invocation",
        status: "admitted",
        package: { origin: toolSelector.origin, id: toolSelector.packageId },
        completed: Promise.resolve({ status: "failed", reason: "not run" }),
      } as unknown as ReturnType<PluginCommandDispatcher["invoke"]>;
    });
  await f.rpc("client.runtime.open");
  const { snapshot } = (await f.rpc("client.contributions.snapshot", {
    attachmentId: "attachment",
  })) as { snapshot: ControlObject };
  await f.rpc("client.command.invoke", {
    attachmentId: "attachment",
    command: { registrationId: "registration", expectedRevision: "1" },
    submissionId: "command",
    profileId: "profile",
    expectedConfigRevision: snapshot["configRevision"] ?? null,
    arguments: {},
  });
  invoke.mockRestore();
  const pending = notification(f.client, "runtime.command.approval.pending", () => true, 15_000);
  const terminal = start(
    { roleId: "review", task: "Review child" },
    new AbortController().signal,
    {
      package: { origin: toolSelector.origin, id: toolSelector.packageId },
      profileId: "profile",
    } as Parameters<typeof start>[2],
    toolSelector.contributionId,
  );
  const asked = (await pending).params as ControlObject;
  const target: ControlObject = {
    approvalId: asked["approvalId"] ?? null,
    callId: asked["callId"] ?? null,
    execution: asked["execution"] ?? null,
    binding: (asked["bindings"] as ControlObject)["decision"] ?? null,
  };
  return { raised: asked, target, terminal };
}

/** A subagent whose command waits for approval, and the ways to decide it. */
async function waitingChild(command: string, startedBy: "tool" | "command" = "tool") {
  const f = await fixture();
  // A file permission of the profile, to revoke.
  await f.runIn(f.workspaceDirectory, "Read note.txt", { files: "always-workspace" });
  const told: unknown[] = [];
  // A connection answers in order, so what the held reply keeps waiting has one of its own.
  const other = await f.connect();
  const peer = createRemoteProfilePeer(other);
  other.onFrame((frame) => {
    const notice = parseRpcEnvelope(frame);
    if (notice.kind !== "notification" || notice.method !== "runtime.approval.resolved") return;
    const { approvalId, decision } = notice.params as ControlObject;
    if (approvalId === asked.target["approvalId"]) told.push(decision);
  });
  f.setChildCommand(command);
  const asked = startedBy === "tool" ? await f.send("Use one child") : await delegate(f);
  const listed = await f.peer.listProfileGrants("profile");
  const grant = listed.grants.find(
    (item) => item.selector.family === "file" && item.status === "active",
  );
  if (!grant) throw new Error("no file permission to revoke");
  const children = async () =>
    (await f.rpc("client.queue.snapshot"))["children"] as ControlObject[];
  // The command that waits is the subagent's own.
  const { runId } = asked.raised["execution"] as ControlObject;
  const goesOn = async () => {
    await asked.terminal;
    await eventually(async () => expect(await lifecycle()).toBe("terminal"));
    // Refused while the session has a turn that has not ended.
    await f.rpc("client.queue.continue");
    await expect(f.runIn(f.workspaceDirectory, "Go on")).resolves.toMatchObject({
      status: "completed",
    });
  };
  const lifecycle = async () => (await children())[0]?.["lifecycle"];
  reply.arm();
  return {
    told,
    revoke: () => peer.revokeProfileGrant(listed, grant),
    allow: async () =>
      parseRpcEnvelope(
        await other.sendFrame(
          encodeRpcRequest("client.command.approval.decide", "allow", {
            target: asked.target,
            decision: "allow-once",
          }),
        ),
      ),
    stop: () => f.rpc("client.child.stop", { childRunId: runId ?? null }),
    /** The commands a window is asked about when it opens, and the answer to the next one. */
    async asksNext() {
      const next = await f.send("Run directly");
      const shown = (await f.rpc("client.command.state.get"))["pendingApproval"];
      await f.rpc("client.command.approval.decide", {
        target: next.target,
        decision: "allow-once",
      });
      return { shown, next: next.raised, ended: (await next.terminal).params };
    },
    stopping: () => eventually(async () => expect(await lifecycle()).toBe("stopping")),
    ran: () => existsSync(join(f.workspaceDirectory, `${command}.txt`)),
    /** The turns are over and the next message runs. */
    goesOn,
    /** The approval has the one decision, its turn is over, and the profile goes on working. */
    async settledAs(decision: string) {
      await goesOn();
      expect(told).toEqual([decision]);
      const database = new DatabaseSync(join(f.stateDirectory, "journal.sqlite"), {
        readOnly: true,
      });
      try {
        const saved = database
          .prepare("SELECT decision FROM journal_approvals_v3 WHERE approval_id = ?")
          .all(asked.target["approvalId"] as string);
        expect(saved.map((row) => row["decision"])).toEqual([decision]);
      } finally {
        database.close();
      }
      await expect(f.peer.listProfileGrants("profile")).resolves.toMatchObject({
        profileId: "profile",
      });
    },
    async close() {
      reply.broken = false;
      reply.release.resolve();
      await other.close();
      await f.close();
    },
  };
}

it("a revoke that stops a waiting subagent leaves the approval its one denial", async () => {
  const child = await waitingChild("revoked", "command");
  try {
    const revoked = child.revoke();
    await reply.decided.promise;
    await child.stopping();
    reply.release.resolve();
    await revoked;
    await child.settledAs("denied");
    expect(child.ran()).toBe(false);
  } finally {
    await child.close();
  }
});

it("a revoke during a subagent's stop takes the stop's decision, and the profile stays usable", async () => {
  const child = await waitingChild("stopped");
  try {
    await child.stop();
    await reply.decided.promise;
    const revoked = child.revoke();
    await reply.revoked.promise;
    reply.release.resolve();
    await revoked;
    await child.settledAs("cancelled");
    expect(child.ran()).toBe(false);
  } finally {
    await child.close();
  }
});

it("a stop during an Allow keeps the Allow on record, and the stopped command does not run", async () => {
  const child = await waitingChild("allowed");
  try {
    const allowed = child.allow();
    await reply.decided.promise;
    await child.stop();
    await child.stopping();
    reply.release.resolve();
    expect(await allowed).toMatchObject({ result: { decision: "allow-once" } });
    await child.settledAs("approved");
    expect(child.ran()).toBe(false);
  } finally {
    await child.close();
  }
});

it("an Allow during a subagent's stop is refused", async () => {
  const child = await waitingChild("late");
  try {
    await child.stop();
    await reply.decided.promise;
    const allowed = child.allow();
    reply.release.resolve();
    expect(await allowed).toMatchObject({ error: { code: -32007 } });
    await child.settledAs("cancelled");
    expect(child.ran()).toBe(false);
  } finally {
    await child.close();
  }
});

it("a subagent whose stop cannot be saved still ends, and the next message runs", async () => {
  const child = await waitingChild("unsaved");
  try {
    reply.broken = true;
    await child.stop();
    await child.goesOn();
    expect(child.ran()).toBe(false);
    reply.broken = false;
    reply.armed = false;
    // The stopped command's card is gone: it could not be answered, and would hide this one.
    const { shown, next, ended } = await child.asksNext();
    expect(shown).toEqual(next);
    expect(ended).toMatchObject({ status: "completed" });
    expect(child.told).toEqual(["cancelled"]);
  } finally {
    await child.close();
  }
});
