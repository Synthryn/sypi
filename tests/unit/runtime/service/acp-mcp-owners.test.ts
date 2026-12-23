import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { profileOf, ownSession } from "./folder-mcp.fixture.ts";
import { type Window, withFolders } from "./folder-runs.fixture.ts";

const sessionOf = (shown: Window) =>
  (JSON.parse(shown.opened["frame"] as string) as { identity: { sessionId: string } }).identity
    .sessionId;

const attach = (shown: Window, sessionId: string, endpoint: string, name = "acp-srv") =>
  shown.rpc("client.acp.mcp.attach", {
    profileId: profileOf(shown),
    sessionId,
    stdioApproved: [],
    servers: [{ type: "sse", name, url: endpoint, headers: [] }],
  });

it("another connection in the same folder can neither detach nor replace a session's servers", async () => {
  const fixture = await httpRevisionFixture("2024-11-05");
  try {
    await withFolders(async ({ folders, window }) => {
      const owner = await ownSession(await window("window-owner", folders.b));
      const other = await window("window-other", folders.b);
      await attach(owner, sessionOf(owner), fixture.endpoint);
      expect(fixture.streams).toBe(1);
      await other.rpc("client.acp.mcp.detach", { sessionId: sessionOf(owner) });
      await expect(attach(other, sessionOf(owner), fixture.endpoint, "mine")).rejects.toThrow(
        /ACP session is not attached/,
      );
      expect(fixture.streams).toBe(1);
      await owner.rpc("client.acp.mcp.detach", { sessionId: sessionOf(owner) });
      await eventually(() => expect(fixture.streams).toBe(0));
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("overlapping attaches for one session leave nothing behind after a detach", async () => {
  const first = await httpRevisionFixture("2024-11-05");
  const second = await httpRevisionFixture("2024-11-05");
  try {
    await withFolders(async ({ folders, window }) => {
      const b = await ownSession(await window("window-b", folders.b));
      const id = sessionOf(b);
      await Promise.all([
        attach(b, id, first.endpoint, "first"),
        attach(b, id, second.endpoint, "second"),
      ]);
      // Without a live server first, "nothing left after detach" would hold for two failed attaches.
      await eventually(() => expect(first.streams + second.streams).toBe(1));
      await b.rpc("client.acp.mcp.detach", { sessionId: id });
      await eventually(() => expect([first.streams, second.streams]).toEqual([0, 0]));
    });
  } finally {
    await first.close();
    await second.close();
  }
}, 30_000);

it("attaching again closes the servers of the attach before it", async () => {
  const fixture = await httpRevisionFixture("2024-11-05");
  try {
    await withFolders(async ({ folders, window }) => {
      const b = await ownSession(await window("window-b", folders.b));
      await attach(b, sessionOf(b), fixture.endpoint, "first");
      await attach(b, sessionOf(b), fixture.endpoint, "second");
      expect(fixture.streams).toBe(1);
      await b.rpc("client.acp.mcp.detach", { sessionId: sessionOf(b) });
      await eventually(() => expect(fixture.streams).toBe(0));
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("an attach takes a bounded number of servers and says the limit", async () => {
  await withFolders(async ({ folders, window }) => {
    const b = await ownSession(await window("window-b", folders.b));
    const servers = Array.from({ length: 17 }, (_, n) => ({
      type: "http",
      name: `s${n}`,
      url: "http://127.0.0.1:1/",
      headers: [],
    }));
    await expect(
      b.rpc("client.acp.mcp.attach", {
        profileId: profileOf(b),
        sessionId: sessionOf(b),
        stdioApproved: [],
        servers,
      }),
    ).rejects.toThrow(/at most 16 servers, got 17/);
  });
}, 30_000);

it("a stdio server the attach does not approve starts no process", async () => {
  await withFolders(async ({ folders, window }) => {
    const b = await ownSession(await window("window-b", folders.b));
    const server = fileURLToPath(new URL("../../../fixtures/mcp-revisions.mjs", import.meta.url));
    const started = join(folders.a, "..", "unapproved-starts.txt");
    const result = await b.rpc("client.acp.mcp.attach", {
      profileId: profileOf(b),
      sessionId: sessionOf(b),
      stdioApproved: [],
      servers: [
        {
          name: "local",
          command: realpathSync(process.execPath),
          args: [server, "2025-11-25", started],
          env: [],
        },
      ],
    });
    expect(result["connected"]).toEqual([]);
    expect(existsSync(started)).toBe(false);
  });
}, 30_000);

const created = async (shown: Window) =>
  (
    (await shown.rpc("client.session.create", { profileId: profileOf(shown) }))["session"] as {
      id: string;
    }
  ).id;

const answerOf = async (attempt: Promise<unknown>) =>
  attempt.then(
    () => "attached",
    (error: Error) => error.message.replace(/"id":"[^"]*"/u, ""),
  );

it("a connection cannot attach servers to a session it does not show, and the answer does not tell whether the session exists", async () => {
  const fixture = await httpRevisionFixture("2024-11-05");
  try {
    await withFolders(async ({ folders, window }) => {
      const a = await window("window-a", folders.b);
      const b = await window("window-b", folders.b);
      const shown = await created(b);
      const foreign = await answerOf(attach(a, shown, fixture.endpoint));
      const unknown = await answerOf(attach(a, "nobody-opened-this", fixture.endpoint));
      expect(foreign).toMatch(/ACP session is not attached/);
      expect(foreign).toBe(unknown);
      expect(fixture.streams).toBe(0);
      // The refused attaches left the real owner free to attach.
      await attach(b, shown, fixture.endpoint);
      expect(fixture.streams).toBe(1);
      await b.rpc("client.acp.mcp.detach", { sessionId: shown });
      await eventually(() => expect(fixture.streams).toBe(0));
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("a connection that merely shows or activates a session may not attach to it", async () => {
  const fixture = await httpRevisionFixture("2024-11-05");
  try {
    await withFolders(async ({ folders, window }) => {
      const b = await window("window-b", folders.b);
      const made = await created(b);
      // A window connecting now shows the session `b` just made, and may switch profiles onto it.
      const viewer = await window("window-viewer", folders.b);
      expect(sessionOf(viewer)).toBe(made);
      await viewer.rpc("client.profile.select", { profileId: profileOf(viewer) });
      const shown = await answerOf(attach(viewer, made, fixture.endpoint));
      const unknown = await answerOf(attach(viewer, "nobody-opened-this", fixture.endpoint));
      expect(shown).toMatch(/ACP session is not attached/);
      expect(shown).toBe(unknown);
      expect(fixture.streams).toBe(0);
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("a question from a session's server appears in that session, not in the newest window", async () => {
  const fixture = await httpRevisionFixture("2024-11-05");
  const question = "asks for your workspace folders";
  try {
    await withFolders(async ({ folders, window }) => {
      const b = await window("window-b", folders.b);
      const shown = await created(b);
      await attach(b, shown, fixture.endpoint);
      const newest = await window("window-newest", folders.b);
      const elsewhere = await created(newest);
      fixture.request("roots/list").catch(() => undefined);
      const asked = () =>
        [...b.notices, ...newest.notices].filter((notice) => notice.includes(question));
      await eventually(() => expect(asked().length).toBeGreaterThan(0));
      expect(asked().every((notice) => notice.includes(shown))).toBe(true);
      expect(asked().some((notice) => notice.includes(elsewhere))).toBe(false);
      await b.rpc("client.acp.mcp.detach", { sessionId: shown });
    });
  } finally {
    await fixture.close();
  }
}, 30_000);
