import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { remember, type Window, withFolders } from "./folder-runs.fixture.ts";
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
      await vi.waitFor(() => expect(asked().length).toBeGreaterThan(0));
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
      const approval = await vi.waitFor(() => {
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
