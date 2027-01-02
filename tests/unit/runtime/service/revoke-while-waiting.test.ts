import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { beforeEach, expect, it, vi } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type * as Journal from "../../../../packages/runtime/src/storage/journal.ts";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { eventually } from "../../../helpers/eventually.ts";
import { connectIn, profileOf } from "./folder-mcp.fixture.ts";
import {
  remember,
  targetOf,
  type Fixture,
  type Window,
  withFolders,
} from "./folder-runs.fixture.ts";

// Revoking a permission denies what its profile waits for: the windows are told, the journal keeps
// the decision, and an answer that comes later changes nothing.

// The real journal; while `broken`, it does not save a decision on an approval.
const decisions = vi.hoisted(() => ({ broken: false }));
vi.mock("../../../../packages/runtime/src/storage/journal.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof Journal>();
  return {
    ...actual,
    openJournal: async (path: string) => {
      const journal = await actual.openJournal(path);
      const resolve = journal.resolveApproval.bind(journal);
      journal.resolveApproval = async (input) => {
        if (decisions.broken) throw new Error("disk I/O error");
        return resolve(input);
      };
      return journal;
    },
  };
});
beforeEach(() => {
  decisions.broken = false;
});

const SERVER = fileURLToPath(new URL("../../../fixtures/mcp-revisions.mjs", import.meta.url));

/** The parameters of every `method` notice the window was sent. */
const told = (window: Window, method: string) =>
  window.notices
    .filter((_, at) => window.heard[at] === method)
    .map((params) => JSON.parse(params) as ControlObject);

/** The decisions the window was told for one approval. */
const toldOf = (window: Window, approvalId: unknown) =>
  told(window, "runtime.approval.resolved")
    .filter((params) => params["approvalId"] === approvalId)
    .map((params) => params["decision"]);

/** The newest approval of a kind, once the window heard of it. */
const raisedIn = (window: Window, method: string) =>
  eventually(() => {
    const raised = told(window, method).at(-1);
    if (raised === undefined) throw new Error(`no ${method} yet`);
    return raised;
  });

/** Keeps a file permission and a command permission for the folder, so there is one to revoke. */
async function keepPermissions(f: Fixture, window: Window) {
  f.keep.scope = "workspace";
  await expect(window.run("write:kept.txt")).resolves.toBe("completed");
  f.keep.hold = true;
  const kept = window.run("run:kept");
  await remember(window, await f.commandAsked(), "workspace");
  await expect(kept).resolves.toBe("completed");
}

/** Sends the revoke of the kept permission of `family`. */
async function revoker(window: Window, family: string) {
  const profileId = profileOf(window);
  const listed = await window.rpc("client.profile.grants.list", { profileId });
  const grant = (listed["grants"] as ControlObject[]).find(
    (entry) => entry["family"] === family && entry["status"] === "active",
  );
  return () =>
    window.rpc("client.profile.grants.revoke", {
      profileId,
      incarnation: listed["incarnation"] as string,
      grantId: grant?.["id"] ?? `no ${family} grant`,
      expectedEpoch: listed["epoch"] as number,
      expectedRevision: grant?.["revision"] ?? 0,
    });
}

interface Waiting {
  readonly approvalId: unknown;
  /** Answers it with "allow once". */
  readonly allow: () => Promise<unknown>;
  /** Settles once what asked has ended. */
  readonly over: Promise<unknown>;
}

const allowFile = (window: Window, approval: ControlObject) => () =>
  window.rpc("client.approval.decide", { approval, decision: "allow-once" });
const allowCommand = (window: Window, raised: ControlObject) => () =>
  window.rpc("client.command.approval.decide", {
    target: targetOf(raised),
    decision: "allow-once",
  });
const allowMcp = (window: Window, approval: ControlObject) => () =>
  window.rpc("client.mcp.approval.decide", { approval, decision: "allow-once" });

async function fileWaits(window: Window): Promise<Waiting> {
  const over = window.run("read:f.txt");
  const raised = await eventually(() => {
    const last = told(window, "runtime.approval.pending").at(-1);
    expect(last).toMatchObject({ operation: "read" });
    return last as ControlObject;
  });
  return { approvalId: raised["approvalId"], allow: allowFile(window, raised), over };
}

async function commandWaits(window: Window, f: Fixture): Promise<Waiting> {
  const over = window.run("run:another");
  const raised = await f.commandAsked();
  return { approvalId: raised["approvalId"], allow: allowCommand(window, raised), over };
}

async function mcpToolWaits(window: Window, _f: Fixture, endpoint: string): Promise<Waiting> {
  await connectIn(window, "remote", endpoint);
  const over = window.run("call:mcp");
  const raised = await raisedIn(window, "runtime.mcp.approval.pending");
  return { approvalId: raised["approvalId"], allow: allowMcp(window, raised), over };
}

async function mcpReadWaits(window: Window, _f: Fixture, endpoint: string): Promise<Waiting> {
  await connectIn(window, "remote", endpoint);
  const profileId = profileOf(window);
  const page = await window.rpc("client.mcp.context.page", { profileId, serverId: "remote" });
  const over = window.rpc("client.mcp.context.invoke", {
    operationId: randomUUID(),
    profileId,
    serverId: "remote",
    reference: (page["entries"] as ControlObject[])[0]?.["reference"] as string,
    arguments: {},
  });
  const raised = await raisedIn(window, "runtime.mcp.context.approval.pending");
  return { approvalId: raised["approvalId"], allow: allowMcp(window, raised), over };
}

async function mcpStartWaits(window: Window, f: Fixture): Promise<Waiting> {
  const profileId = profileOf(window);
  const { revision } = await window.rpc("client.mcp.settings.get", { profileId });
  await window.rpc("client.mcp.settings.set", {
    profileId,
    scope: "profile",
    expectedRevision: revision,
    server: {
      id: "local",
      name: "local",
      enabled: true,
      transport: {
        kind: "stdio",
        command: realpathSync(process.execPath),
        argv: [SERVER, "2025-11-25", join(f.folders.a, "..", "starts.txt")],
      },
    },
  });
  const over = window
    .rpc("client.mcp.connection.connect", { profileId, serverId: "local" })
    .catch(() => undefined);
  const raised = await f.commandAsked();
  return { approvalId: raised["approvalId"], allow: allowCommand(window, raised), over };
}

const waitingIn = async (window: Window) =>
  (await window.rpc("client.queue.snapshot"))["waitingApprovals"] as ControlObject[];

/** The decisions the journal of a stopped runtime keeps for one approval. */
function savedDecisions(stateDirectory: string, approvalId: unknown) {
  const database = new DatabaseSync(join(stateDirectory, "journal.sqlite"), { readOnly: true });
  try {
    return database
      .prepare("SELECT decision FROM journal_approvals_v3 WHERE approval_id = ?")
      .all(approvalId as string)
      .map((row) => row["decision"]);
  } finally {
    database.close();
  }
}

it.each([
  { what: "a file read", family: "file", ask: fileWaits },
  { what: "a command", family: "command", ask: commandWaits },
  { what: "an MCP tool call", family: "file", ask: mcpToolWaits },
  { what: "an MCP resource read", family: "file", ask: mcpReadWaits },
  { what: "the start of an MCP server", family: "command", ask: mcpStartWaits },
])(
  "revoking a $family permission denies $what that waits, in every window and in the journal",
  async ({ family, ask }) => {
    const server = await httpRevisionFixture("2025-11-25", {
      capabilities: { tools: {}, resources: {} },
      contextReply: (message: ControlObject) =>
        message["method"] === "resources/list"
          ? { resources: [{ uri: "file:///note.txt", name: "Note" }] }
          : undefined,
    });
    try {
      await withFolders(async (f) => {
        const window = await f.window("window", f.folders.a);
        await keepPermissions(f, window);
        const revoke = await revoker(window, family);
        const waiting = await ask(window, f, server.endpoint);
        expect(await waitingIn(window)).toMatchObject([{ approvalId: waiting.approvalId }]);

        await expect(revoke()).resolves.toMatchObject({ profileId: profileOf(window) });
        expect(toldOf(window, waiting.approvalId)).toEqual(["denied"]);
        await expect(waiting.allow()).rejects.toThrow("could not commit");
        await waiting.over;
        expect(toldOf(window, waiting.approvalId)).toEqual(["denied"]);
        const commands = told(window, "runtime.command.approval.resolved").filter(
          ({ approval }) => (approval as ControlObject)["approvalId"] === waiting.approvalId,
        );
        expect(commands.map(({ decision }) => decision)).toEqual(
          ask === commandWaits || ask === mcpStartWaits ? ["denied"] : [],
        );

        const later = await f.window("later", f.folders.a);
        expect(await waitingIn(later)).toEqual([]);
        expect(later.opened["pendingApproval"]).toBeUndefined();
        let saved: unknown[] = [];
        await f.restart(f.folders.a, undefined, (stateDirectory) => {
          saved = savedDecisions(stateDirectory, waiting.approvalId);
        });
        expect(saved).toEqual(["denied"]);
      });
    } finally {
      await server.close();
    }
  },
);

it.each(["allow", "revoke"] as const)(
  "an approval answered while its permission is revoked gets one decision (%s sent first)",
  async (first) => {
    await withFolders(async (f) => {
      const window = await f.window("window", f.folders.a);
      await keepPermissions(f, window);
      const revoke = await revoker(window, "file");
      const waiting = await fileWaits(window);
      const revoked = first === "revoke" ? revoke() : undefined;
      const allowed = waiting.allow().then(
        () => "approved",
        () => "denied",
      );
      await (revoked ?? revoke());
      const decision = await allowed;
      expect(decision).toBe(first === "allow" ? "approved" : "denied");
      await waiting.over;
      expect(toldOf(window, waiting.approvalId)).toEqual([decision]);
      expect(await waitingIn(window)).toEqual([]);
    });
  },
);

it("a denial the journal cannot save is still a denial, and the windows are told", async () => {
  await withFolders(async (f) => {
    const window = await f.window("window", f.folders.a);
    await keepPermissions(f, window);
    const revoke = await revoker(window, "file");
    const waiting = await fileWaits(window);
    decisions.broken = true;
    await expect(revoke()).resolves.toMatchObject({ profileId: profileOf(window) });
    expect(toldOf(window, waiting.approvalId)).toEqual(["denied"]);
    decisions.broken = false;
    await expect(waiting.allow()).rejects.toThrow("could not commit");
    await waiting.over;
    expect(f.results.join("")).not.toContain("text of folder a");
    expect(await waitingIn(window)).toEqual([]);
    const later = await f.window("later", f.folders.a);
    expect(await waitingIn(later)).toEqual([]);
    expect(later.opened["pendingApproval"]).toBeUndefined();
  });
});
