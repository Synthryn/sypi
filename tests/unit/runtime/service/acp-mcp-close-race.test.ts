import { expect, it, vi } from "vitest";
import type * as Owners from "../../../../packages/runtime/src/service/application/folder-owners.ts";
import type { RuntimeContext } from "../../../../packages/runtime/src/service/application/context.ts";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { profileOf } from "./folder-mcp.fixture.ts";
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
      const b = await window("window-b", folders.b);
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
      const b = await window("window-b", folders.b);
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
