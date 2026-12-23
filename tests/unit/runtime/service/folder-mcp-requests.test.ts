import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { remember, targetOf, type Window, withFolders } from "./folder-runs.fixture.ts";
import { connectIn, profileOf, statusOf } from "./folder-mcp.fixture.ts";

const SERVER = fileURLToPath(new URL("../../../fixtures/mcp-revisions.mjs", import.meta.url));

// A window in another folder: its server questions, selections, context and commands are that folder's.

const sessionOf = async (shown: Window) =>
  (
    (await shown.rpc("client.session.create", { profileId: profileOf(shown) }))[
      "session"
    ] as ControlObject
  )["id"] as string;

const selection = async (shown: Window) =>
  (await shown.rpc("client.runtime.open"))["selectionRevision"];

it("a server in another folder asks that folder's window to share its folders", async () => {
  const fixture = await httpRevisionFixture("2024-11-05");
  const question = "asks for your workspace folders";
  try {
    await withFolders(async ({ folders, window }) => {
      const b = await window("window-b", folders.b);
      const shownInB = await sessionOf(b);
      await connectIn(b, "b-only", fixture.endpoint, "project", "2024-11-05");
      // The newest window is in the launch folder and shows its own chat; the question is still /B's.
      const a = await window("window-a", folders.a);
      const shownInA = await sessionOf(a);
      fixture.request("roots/list").catch(() => undefined);
      const asked = () =>
        [...a.notices, ...b.notices].filter((notice) => notice.includes(question));
      await eventually(() => expect(asked().length).toBeGreaterThan(0));
      expect(asked().every((notice) => notice.includes(shownInB))).toBe(true);
      expect(asked().some((notice) => notice.includes(shownInA))).toBe(false);
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("connecting a server in another folder moves only that folder's next selection", async () => {
  const fixture = await httpRevisionFixture("2025-11-25");
  try {
    await withFolders(async ({ folders, window }) => {
      const a = await window("window-a", folders.a);
      const b = await window("window-b", folders.b);
      const profileId = profileOf(a);
      const { revision } = await a.rpc("client.mcp.settings.get", { profileId });
      await a.rpc("client.mcp.settings.set", {
        profileId,
        scope: "profile",
        expectedRevision: revision,
        server: {
          id: "shared",
          name: "shared",
          enabled: true,
          transport: { kind: "remote", url: fixture.endpoint },
        },
      });
      const before = { a: await selection(a), b: await selection(b) };
      await b.rpc("client.mcp.connection.connect", { profileId, serverId: "shared" });
      await expect(selection(b)).resolves.not.toBe(before.b);
      await expect(selection(a)).resolves.toBe(before.a);
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("a window in another folder pages and picks the context of servers connected there", async () => {
  const fixture = await httpRevisionFixture("2025-11-25", {
    capabilities: { resources: {} },
    contextReply: (message: ControlObject) =>
      message["method"] === "resources/list"
        ? { resources: [{ uri: "file:///b/note.txt", name: "B note" }] }
        : message["method"] === "resources/read"
          ? { contents: [{ uri: "file:///b/note.txt", text: "B's note" }] }
          : undefined,
  });
  try {
    await withFolders(async ({ folders, window }) => {
      const b = await window("window-b", folders.b);
      const profileId = profileOf(b);
      await connectIn(b, "b-ctx", fixture.endpoint);
      const page = await b.rpc("client.mcp.context.page", { profileId, serverId: "b-ctx" });
      const entries = page["entries"] as ControlObject[];
      expect(entries).toEqual([
        expect.objectContaining({ descriptor: expect.objectContaining({ name: "B note" }) }),
      ]);
      const picked = b.rpc("client.mcp.context.invoke", {
        operationId: randomUUID(),
        profileId,
        serverId: "b-ctx",
        reference: entries[0]?.["reference"] as string,
        arguments: {},
      });
      // Reading the resource needs the user's consent, asked in /B's window.
      const approval = await eventually(() => {
        const notice = b.notices.find((params) => params.includes('"grantId"'));
        expect(notice).toBeDefined();
        return JSON.parse(notice ?? "{}") as ControlObject;
      });
      const offers = await b.rpc("client.mcp.approval.offers.get", { approval });
      await b.rpc("client.mcp.approval.decide", {
        approval,
        decision: "allow-once",
        offerId: offers["defaultOfferId"],
        revision: offers["revision"],
        expectedEpoch: offers["epoch"],
        highRiskConfirmed: false,
      });
      await expect(picked).resolves.toMatchObject({ status: "completed" });
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("a server started in another folder runs there, under the commands kept for that folder", async () => {
  await withFolders(async ({ folders, window, commandAsked }) => {
    const a = await window("window-a", folders.a);
    const b = await window("window-b", folders.b);
    const profileId = profileOf(a);
    const { revision } = await a.rpc("client.mcp.settings.get", { profileId });
    await a.rpc("client.mcp.settings.set", {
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
          argv: [SERVER, "2025-11-25", join(folders.a, "..", "starts.txt")],
        },
      },
    });
    const inA = a.rpc("client.mcp.connection.connect", { profileId, serverId: "local" });
    const first = await commandAsked();
    expect(first["action"]).toMatchObject({ cwd: folders.a });
    await remember(a, first, "workspace");
    await inA;
    await expect(statusOf(a, "local")).resolves.toBe("connected");
    const inB = b.rpc("client.mcp.connection.connect", { profileId, serverId: "local" });
    const raised = await commandAsked();
    expect(raised["action"]).toMatchObject({ cwd: folders.b });
    await remember(b, raised, "workspace");
    await inB;
    await expect(statusOf(b, "local")).resolves.toBe("connected");
    // The command kept for this folder starts the server again without asking.
    await b.rpc("client.mcp.connection.disconnect", { profileId, serverId: "local" });
    await b.rpc("client.mcp.connection.connect", { profileId, serverId: "local" });
    await expect(statusOf(b, "local")).resolves.toBe("connected");
  });
}, 30_000);

// A server question opens with its approval id and every window hears it; the answer echoed
// back carries the decision.
const asks = (shown: Window) =>
  shown.notices.filter(
    (params) => params.startsWith('{"approvalId"') && !params.includes('"decision"'),
  );

/** Answers the window's open server question with "always in this folder". */
async function always(shown: Window) {
  const approval = JSON.parse(asks(shown).at(-1) ?? "{}") as ControlObject;
  const offers = await shown.rpc("client.mcp.approval.offers.get", { approval });
  const here = (offers["offers"] as ControlObject[]).find(
    (offer) => (offer["scope"] as ControlObject)["kind"] === "workspace",
  );
  await shown.rpc("client.mcp.approval.decide", {
    approval,
    decision: "always-workspace",
    offerId: here?.["id"] ?? "none offered",
    revision: offers["revision"],
    expectedEpoch: offers["epoch"],
    highRiskConfirmed: here?.["highRisk"] === true,
  });
}

async function deny(shown: Window) {
  await shown.rpc("client.mcp.approval.decide", {
    approval: JSON.parse(asks(shown).at(-1) ?? "{}") as ControlObject,
    decision: "deny",
  });
}

async function pick(shown: Window, reference: string, operationId = randomUUID()) {
  return shown.rpc("client.mcp.context.invoke", {
    operationId,
    profileId: profileOf(shown),
    serverId: "kept",
    reference,
    arguments: {},
  });
}

it("reading a server's context always in another folder is kept for that folder alone", async () => {
  const fixture = await httpRevisionFixture("2025-11-25", {
    capabilities: { resources: {} },
    contextReply: (message: ControlObject) =>
      message["method"] === "resources/list"
        ? { resources: [{ uri: "file:///kept.txt", name: "Kept" }] }
        : message["method"] === "resources/read"
          ? { contents: [{ uri: "file:///kept.txt", text: "kept" }] }
          : undefined,
  });
  try {
    await withFolders(async ({ folders, window, restart }) => {
      const a = await window("window-a", folders.a);
      const b = await window("window-b", folders.b);
      const profileId = profileOf(b);
      await connectIn(b, "kept", fixture.endpoint, "profile");
      await a.rpc("client.mcp.connection.connect", { profileId, serverId: "kept" });
      const page = await b.rpc("client.mcp.context.page", { profileId, serverId: "kept" });
      const reference = (page["entries"] as ControlObject[])[0]?.["reference"] as string;
      const first = pick(b, reference);
      await eventually(() => expect(asks(b)).toHaveLength(1));
      await always(b);
      await expect(first).resolves.toMatchObject({ status: "completed" });
      // /B reads again without asking; the launch folder was never told yes and still asks.
      const kept = randomUUID();
      await expect(pick(b, reference, kept)).resolves.toMatchObject({ status: "completed" });
      expect(asks(b)).toHaveLength(1);
      const inA = await a.rpc("client.mcp.context.page", { profileId, serverId: "kept" });
      const second = pick(a, (inA["entries"] as ControlObject[])[0]?.["reference"] as string);
      await eventually(() => expect(asks(a)).toHaveLength(1));
      await deny(a);
      await expect(second).resolves.not.toMatchObject({ status: "completed" });
      // After a restart the kept answer still shows /B its original, and only /B.
      await restart(folders.a);
      const original = { operationId: kept, profileId };
      const inB = await window("window-b", folders.b);
      await expect(inB.rpc("client.mcp.context.original.get", original)).resolves.toMatchObject({
        status: "available",
      });
      const launch = await window("window-a", folders.a);
      await expect(launch.rpc("client.mcp.context.original.get", original)).resolves.toEqual({
        status: "unavailable",
      });
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("calling a server's tool always in another folder is kept for that folder's runs alone", async () => {
  const fixture = await httpRevisionFixture("2025-11-25");
  try {
    await withFolders(async ({ folders, keep, window }) => {
      // Each answer here is the test's own; the fixture would otherwise allow every ask once.
      keep.hold = true;
      const a = await window("window-a", folders.a);
      const b = await window("window-b", folders.b);
      await connectIn(b, "tool", fixture.endpoint, "profile");
      const first = b.run("call:mcp");
      await eventually(() => expect(asks(b)).toHaveLength(1));
      await always(b);
      await expect(first).resolves.toBe("completed");
      await expect(b.run("call:mcp")).resolves.toBe("completed");
      expect(asks(b)).toHaveLength(1);
      await a.rpc("client.mcp.connection.connect", { profileId: profileOf(a), serverId: "tool" });
      Object.assign(a.opened, await a.rpc("client.runtime.open"));
      const inA = a.run("call:mcp");
      // Every window heard /B's question; past it, the launch folder's own run asks again.
      await eventually(() => expect(asks(a)).toHaveLength(2));
      await deny(a);
      await expect(inA).resolves.toBe("completed");
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("revoking a command grant, and only that, stops a stdio server until its next use", async () => {
  await withFolders(async ({ folders, window, commandAsked, keep }) => {
    const a = await window("window-a", folders.a);
    const profileId = profileOf(a);
    const { revision } = await a.rpc("client.mcp.settings.get", { profileId });
    await a.rpc("client.mcp.settings.set", {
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
          argv: [SERVER, "2025-11-25", join(folders.a, "..", "starts.txt")],
        },
      },
    });
    const connecting = a.rpc("client.mcp.connection.connect", { profileId, serverId: "local" });
    await remember(a, await commandAsked(), "workspace");
    await connecting;
    Object.assign(a.opened, await a.rpc("client.runtime.open"));
    keep.scope = "workspace";
    await expect(a.run("write:made.txt")).resolves.toBe("completed");

    const revoke = async (family: string) => {
      const listed = await a.rpc("client.profile.grants.list", { profileId });
      const grant = (listed["grants"] as ControlObject[]).find(
        (entry) => entry["family"] === family && entry["status"] === "active",
      );
      await a.rpc("client.profile.grants.revoke", {
        profileId,
        incarnation: listed["incarnation"] as string,
        grantId: grant?.["id"] ?? `no ${family} grant`,
        expectedEpoch: listed["epoch"] as number,
        expectedRevision: grant?.["revision"] ?? 0,
      });
    };
    await revoke("file");
    await expect(statusOf(a, "local")).resolves.toBe("connected");
    await revoke("command");
    await eventually(async () => expect(await statusOf(a, "local")).toBe("disconnected"));
    const next = a.run("read:f.txt");
    const again = await commandAsked();
    await a.rpc("client.command.approval.decide", {
      target: targetOf(again),
      decision: "allow-once",
    });
    await expect(next).resolves.toBe("completed");
    await expect(statusOf(a, "local")).resolves.toBe("connected");
  });
}, 30_000);
