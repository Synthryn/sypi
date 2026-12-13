import { expect, it, vi } from "vitest";
import type * as Owners from "../../../../packages/runtime/src/service/application/folder-owners.ts";
import type { RuntimeContext } from "../../../../packages/runtime/src/service/application/context.ts";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { profileOf, ownSession } from "./folder-mcp.fixture.ts";
import { withFolders } from "./folder-runs.fixture.ts";

// A connection that closes while its attach waits for the folder's owners leaves no runtime behind.

const gate = vi.hoisted(() => ({
  held: undefined as Promise<void> | undefined,
  entered: undefined as (() => void) | undefined,
  resumed: undefined as (() => void) | undefined,
  ctx: undefined as RuntimeContext | undefined,
}));

vi.mock("../../../../packages/runtime/src/service/application/folder-owners.ts", async (load) => {
  const actual = await load<typeof Owners>();
  return {
    ...actual,
    ownersOf: async (...args: Parameters<typeof actual.ownersOf>) => {
      gate.ctx = args[0];
      gate.entered?.();
      await gate.held;
      const owners = await actual.ownersOf(...args);
      gate.resumed?.();
      return owners;
    },
  };
});

it("an attach whose connection closes while the folder's owners are pending connects nothing", async () => {
  const fixture = await httpRevisionFixture("2024-11-05");
  try {
    await withFolders(async ({ folders, window }) => {
      const b = await ownSession(await window("window-b", folders.b));
      const sessionId = (
        JSON.parse(b.opened["frame"] as string) as { identity: { sessionId: string } }
      ).identity.sessionId;
      let release!: () => void;
      gate.held = new Promise<void>((resolve) => (release = resolve));
      const entered = new Promise<void>((resolve) => (gate.entered = resolve));
      const resumed = new Promise<void>((resolve) => (gate.resumed = resolve));
      const attached = b
        .rpc("client.acp.mcp.attach", {
          profileId: profileOf(b),
          sessionId,
          stdioApproved: [],
          servers: [{ type: "sse", name: "late", url: fixture.endpoint, headers: [] }],
        })
        .catch(() => undefined);
      await entered;
      const windows = gate.ctx?.windows;
      const before = windows?.size ?? 0;
      await b.close();
      // The runtime drops a closed connection's window after it cancels that connection's attaches.
      await vi.waitFor(() => expect(windows?.size).toBeLessThan(before));
      release();
      await resumed;
      await attached;
      // Everything the resumed attach does before its first network wait has run by now.
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(fixture.streams).toBe(0);
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("an attach is judged by the window as of its arrival, not after the owners are built", async () => {
  const fixture = await httpRevisionFixture("2024-11-05");
  try {
    await withFolders(async ({ folders, window }) => {
      const b = await ownSession(await window("window-b", folders.b));
      const sessionId = (
        JSON.parse(b.opened["frame"] as string) as { identity: { sessionId: string } }
      ).identity.sessionId;
      let release!: () => void;
      gate.held = new Promise<void>((resolve) => (release = resolve));
      const entered = new Promise<void>((resolve) => (gate.entered = resolve));
      const attached = b.rpc("client.acp.mcp.attach", {
        profileId: profileOf(b),
        sessionId,
        stdioApproved: [],
        servers: [{ type: "sse", name: "early", url: fixture.endpoint, headers: [] }],
      });
      await entered;
      // The connection now shows another session; the attach was received before that.
      await b.rpc("client.session.create", { profileId: profileOf(b) });
      release();
      await attached;
      expect(fixture.streams).toBe(1);
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("an attach is refused by what the connection had opened on arrival, not after the owners are built", async () => {
  const fixture = await httpRevisionFixture("2024-11-05");
  try {
    await withFolders(async ({ folders, window }) => {
      const b = await window("window-b", folders.b);
      const other = await window("window-other", folders.b);
      const made = (
        (await b.rpc("client.session.create", { profileId: profileOf(b) }))["session"] as {
          id: string;
        }
      ).id;
      let release!: () => void;
      gate.held = new Promise<void>((resolve) => (release = resolve));
      const entered = new Promise<void>((resolve) => (gate.entered = resolve));
      const attached = other
        .rpc("client.acp.mcp.attach", {
          profileId: profileOf(other),
          sessionId: made,
          stdioApproved: [],
          servers: [{ type: "sse", name: "late", url: fixture.endpoint, headers: [] }],
        })
        .then(
          () => "attached",
          () => "refused",
        );
      // Judged on arrival it is answered at once; judged late it would wait here for the owners.
      await Promise.race([entered, attached]);
      // Opening the session now makes `other` its owner, but only for requests that arrive later.
      await other.rpc("client.session.open", { sessionId: made });
      release();
      expect(await attached).toBe("refused");
      expect(fixture.streams).toBe(0);
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("a connection's opened sessions are gone when it closes, so an old id is refused", async () => {
  const fixture = await httpRevisionFixture("2024-11-05");
  try {
    await withFolders(async ({ folders, window }) => {
      gate.held = undefined;
      const b = await window("window-b", folders.b);
      const made = (
        (await b.rpc("client.session.create", { profileId: profileOf(b) }))["session"] as {
          id: string;
        }
      ).id;
      const server = { type: "sse", name: "old", url: fixture.endpoint, headers: [] };
      const attach = (shown: typeof b, sessionId: string) =>
        shown.rpc("client.acp.mcp.attach", {
          profileId: profileOf(shown),
          sessionId,
          stdioApproved: [],
          servers: [server],
        });
      await attach(b, made);
      const opened = gate.ctx?.openedSessions;
      expect(opened?.size).toBe(1);
      await b.close();
      await vi.waitFor(() => expect(opened?.size).toBe(0));
      const later = await window("window-later", folders.b);
      await expect(attach(later, made)).rejects.toThrow(/ACP session is not attached/);
    });
  } finally {
    await fixture.close();
  }
}, 30_000);
