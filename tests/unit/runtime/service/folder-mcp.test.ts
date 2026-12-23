import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { withFolders } from "./folder-runs.fixture.ts";
import {
  connectIn,
  initializations,
  listed,
  mcpPolicy,
  methodOf,
  profileOf,
} from "./folder-mcp.fixture.ts";
import { fixture as childFixture } from "./isolated-child.fixture.ts";
import { gate } from "../sessions/child-work.fixture.ts";

// MCP servers saved for a folder's project are that folder's: listed, connected and used there.

const roots = async (peer: Awaited<ReturnType<typeof httpRevisionFixture>>) =>
  ((await peer.request("roots/list")) as { result: { roots: { uri: string }[] } }).result.roots;

const changed = (messages: readonly unknown[]) =>
  messages.some((message) => methodOf(message) === "notifications/roots/list_changed");

it("a server saved for one folder's project is listed and connected in that folder, and no other", async () => {
  const fixture = await httpRevisionFixture("2025-11-25");
  try {
    await withFolders(async ({ folders, window }) => {
      const a = await window("window-a", folders.a);
      const b = await window("window-b", folders.b);
      await expect(connectIn(b, "b-only", fixture.endpoint)).resolves.toEqual([
        expect.objectContaining({ serverId: "b-only", status: "connected", tools: 1 }),
      ]);
      await expect(listed(b)).resolves.toEqual([
        expect.objectContaining({ serverId: "b-only", status: "connected" }),
      ]);
      await expect(listed(a)).resolves.toEqual([]);
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

// "%40" spells the "@" of an address, which the fixture's model decodes.
it("a run sees the servers connected in its own folder, not the launch folder's", async () => {
  const fixture = await httpRevisionFixture("2025-11-25");
  try {
    await withFolders(async ({ folders, results, window }) => {
      const a = await window("window-a", folders.a);
      const b = await window("window-b", folders.b);
      await connectIn(b, "b-only", fixture.endpoint);
      await expect(b.run("read:%40mcp")).resolves.toBe("completed");
      expect(results.at(-1)).toContain("b-only");
      await expect(a.run("read:%40mcp")).resolves.toBe("completed");
      expect(results.at(-1)).not.toContain("b-only");
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("a run in another folder starts that folder's idle-stopped servers again", async () => {
  const fixture = await httpRevisionFixture("2024-11-05");
  try {
    await withFolders(async ({ folders, results, window }) => {
      await window("window-a", folders.a);
      const b = await window("window-b", folders.b);
      await mcpPolicy(b, { idleStopMinutes: 1 });
      // Only the idle stop's clock is faked; real time still drives everything else.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: true });
      try {
        await connectIn(b, "b-idle", fixture.endpoint, "project", "2024-11-05");
        expect(fixture.streams).toBe(1);
        await vi.advanceTimersByTimeAsync(61_000);
        await eventually(() => expect(fixture.streams).toBe(0));
        Object.assign(b.opened, await b.rpc("client.runtime.open"));
        // The message wakes the server, which moves the selection; like the app, read it again
        // and send once more.
        await expect(b.submit("read:%40mcp")).rejects.toThrow('{"status":"conflict"}');
        Object.assign(b.opened, await b.rpc("client.runtime.open"));
        await expect(b.run("read:%40mcp")).resolves.toBe("completed");
      } finally {
        vi.useRealTimers();
      }
      expect(fixture.streams).toBe(1);
      expect(results.at(-1)).toContain("b-idle");
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("a run is given the instructions of the servers connected in its own folder", async () => {
  const fixture = await httpRevisionFixture("2025-11-25", { instructions: "Guidance of b-only." });
  try {
    await withFolders(async ({ folders, requests, window }) => {
      const a = await window("window-a", folders.a);
      const b = await window("window-b", folders.b);
      await mcpPolicy(b, { injectInstructions: true });
      await connectIn(b, "b-only", fixture.endpoint);
      Object.assign(a.opened, await a.rpc("client.runtime.open"));
      await expect(b.run("read:f.txt")).resolves.toBe("completed");
      expect(requests.at(-1)).toContain("Guidance of b-only.");
      await expect(a.run("read:f.txt")).resolves.toBe("completed");
      expect(requests.at(-1)).not.toContain("Guidance of b-only.");
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("a folder's project file is read from that folder and its servers saved for that folder", async () => {
  const fixture = await httpRevisionFixture("2024-11-05");
  try {
    await withFolders(async ({ folders, window }) => {
      const a = await window("window-a", folders.a);
      const b = await window("window-b", folders.b);
      await mcpPolicy(b, { readProjectFile: "on" });
      writeFileSync(
        join(folders.b, ".mcp.json"),
        JSON.stringify({ mcpServers: { "b-file": { url: fixture.endpoint } } }),
      );
      await expect(
        b.rpc("client.mcp.projectFile.list", { profileId: profileOf(b) }),
      ).resolves.toMatchObject({
        present: true,
        candidates: [expect.objectContaining({ id: "b-file", state: "approved" })],
      });
      await expect(listed(b)).resolves.toEqual([expect.objectContaining({ serverId: "b-file" })]);
      await expect(listed(a)).resolves.toEqual([]);
      // Servers saved from the file start disabled; enable this one and connect it.
      await connectIn(b, "b-file", fixture.endpoint, "project", "2024-11-05");
      expect(fixture.streams).toBe(1);
      writeFileSync(
        join(folders.b, ".mcp.json"),
        JSON.stringify({ mcpServers: { "b-file": { url: `${fixture.endpoint}?v2` } } }),
      );
      const file = await b.rpc("client.mcp.projectFile.list", { profileId: profileOf(b) });
      const [candidate] = file["candidates"] as ControlObject[];
      expect(candidate).toMatchObject({ id: "b-file", state: "changed" });
      await b.rpc("client.mcp.projectFile.approve", {
        profileId: profileOf(b),
        id: "b-file",
        digest: candidate?.["digest"],
      });
      // The approved change stops the server this folder had connected.
      await eventually(() => expect(fixture.streams).toBe(0));
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("a server connected in another folder is given that folder and its added directories as roots, and only it hears of a change", async () => {
  // An HTTP server can ask the client a question unprompted only over the 2024-11-05 event stream.
  const [inA, inB] = await Promise.all([
    httpRevisionFixture("2024-11-05"),
    httpRevisionFixture("2024-11-05"),
  ]);
  try {
    await withFolders(async ({ folders, window, restart }) => {
      const a = await window("window-a", folders.a);
      const b = await window("window-b", folders.b);
      await mcpPolicy(b, { roots: "on" });
      await connectIn(a, "a-only", inA.endpoint, "project", "2024-11-05");
      await connectIn(b, "b-only", inB.endpoint, "project", "2024-11-05");
      await expect(roots(inB)).resolves.toEqual([
        expect.objectContaining({ uri: pathToFileURL(folders.b).href }),
      ]);
      await expect(roots(inA)).resolves.toEqual([
        expect.objectContaining({ uri: pathToFileURL(folders.a).href }),
      ]);
      const added = join(folders.b, "..", "b-added");
      mkdirSync(added);
      await expect(
        b.rpc("client.workspace.directories", { action: "add", path: realpathSync(added) }),
      ).resolves.toMatchObject({ ok: true });
      await eventually(() => expect(changed(inB.messages)).toBe(true));
      await expect(roots(inB)).resolves.toEqual([
        expect.objectContaining({ uri: pathToFileURL(folders.b).href }),
        expect.objectContaining({ uri: pathToFileURL(realpathSync(added)).href }),
      ]);
      // A question answered over A's own connection comes after anything A was told before it.
      await expect(roots(inA)).resolves.toHaveLength(1);
      expect(changed(inA.messages)).toBe(false);
      // Stopping the runtime closes every folder's connections, not just the launch folder's.
      expect([inA.streams, inB.streams]).toEqual([1, 1]);
      await restart(folders.a);
      await eventually(() => expect([inA.streams, inB.streams]).toEqual([0, 0]));
    });
  } finally {
    await Promise.all([inA.close(), inB.close()]);
  }
}, 30_000);

it("closing a folder's last window closes that folder's servers, and reopening it connects again", async () => {
  const [inA, inB] = await Promise.all([
    httpRevisionFixture("2024-11-05"),
    httpRevisionFixture("2024-11-05"),
  ]);
  try {
    await withFolders(async ({ folders, model, window }) => {
      const a = await window("window-a", folders.a);
      const b = await window("window-b", folders.b);
      await connectIn(a, "a-only", inA.endpoint, "project", "2024-11-05");
      await connectIn(b, "b-only", inB.endpoint, "project", "2024-11-05");
      expect([inA.streams, inB.streams]).toEqual([1, 1]);
      await b.close();
      await eventually(() => expect([inA.streams, inB.streams]).toEqual([1, 0]));
      await expect(listed(a)).resolves.toEqual([
        expect.objectContaining({ serverId: "a-only", status: "connected" }),
      ]);
      // A run still working there keeps them until it ends, though no window shows the folder.
      const busy = await window("window-b-busy", folders.b);
      const { promise: until, resolve: answer } = gate<void>();
      model.until = until;
      await busy.submit("read:note.txt");
      await eventually(() => expect(model.asked).toBeGreaterThan(0));
      await busy.rpc("client.mcp.connection.connect", {
        profileId: profileOf(busy),
        serverId: "b-only",
      });
      await busy.close();
      // A later request is answered only after the runtime has seen the window go.
      await listed(a);
      expect([inA.streams, inB.streams]).toEqual([1, 1]);
      answer();
      model.until = undefined;
      await eventually(() => expect([inA.streams, inB.streams]).toEqual([1, 0]));
      const again = await window("window-b-again", folders.b);
      await expect(
        again.rpc("client.mcp.connection.connect", {
          profileId: profileOf(again),
          serverId: "b-only",
        }),
      ).resolves.toEqual([expect.objectContaining({ serverId: "b-only", status: "connected" })]);
      expect([inA.streams, inB.streams]).toEqual([1, 1]);
    });
  } finally {
    await Promise.all([inA.close(), inB.close()]);
  }
}, 30_000);

it("a profile server changed in one window drops its connection in every open folder", async () => {
  const fixture = await httpRevisionFixture("2024-11-05");
  try {
    await withFolders(async ({ folders, window }) => {
      const a = await window("window-a", folders.a);
      const b = await window("window-b", folders.b);
      await connectIn(a, "shared", fixture.endpoint, "profile", "2024-11-05");
      await b.rpc("client.mcp.connection.connect", { profileId: profileOf(b), serverId: "shared" });
      expect(fixture.streams).toBe(2);
      const { revision } = await a.rpc("client.mcp.settings.get", { profileId: profileOf(a) });
      await a.rpc("client.mcp.settings.set", {
        profileId: profileOf(a),
        scope: "profile",
        expectedRevision: revision,
        server: {
          id: "shared",
          name: "shared",
          enabled: true,
          transport: {
            kind: "remote",
            url: `${fixture.endpoint}?moved`,
            protocolVersion: "2024-11-05",
          },
        },
      });
      // Both folders stop the server, not only the launch folder.
      await eventually(() => expect(fixture.streams).toBe(0));
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("opening a window in another folder connects nothing there until that window asks", async () => {
  const fixture = await httpRevisionFixture("2025-11-25");
  try {
    await withFolders(async ({ folders, window }) => {
      const a = await window("window-a", folders.a);
      await connectIn(a, "shared", fixture.endpoint, "profile");
      expect(initializations(fixture.messages)).toBe(1);
      const b = await window("window-b", folders.b);
      await expect(listed(b)).resolves.toEqual([
        expect.objectContaining({ serverId: "shared", status: "disconnected" }),
      ]);
      expect(initializations(fixture.messages)).toBe(1);
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("an agent started from a window in another folder reads that folder's MCP resources", async () => {
  const fixture = await httpRevisionFixture("2025-11-25");
  const f = await childFixture();
  const other = await f.connect();
  try {
    const outside = join(f.workspaceDirectory, "..", "outside");
    mkdirSync(outside);
    let serial = 0;
    const ask = async (method: string, params: ControlObject = {}) => {
      const reply = parseRpcEnvelope(
        await other.sendFrame(encodeRpcRequest(method, `mcp-${++serial}`, params)),
      );
      if (reply.kind !== "response" || "error" in reply) throw new Error(JSON.stringify(reply));
      return reply.result as ControlObject;
    };
    const opened = await ask("client.runtime.open", { workspace: outside });
    const profileId = (opened["profile"] as ControlObject)["id"] as string;
    await ask("client.mcp.settings.set", {
      profileId,
      scope: "project",
      expectedRevision: 0,
      server: {
        id: "outside-only",
        name: "outside-only",
        enabled: true,
        transport: { kind: "remote", url: fixture.endpoint },
      },
    });
    await ask("client.mcp.connection.connect", { profileId, serverId: "outside-only" });
    f.setChildCommand("read:@mcp");
    await expect(f.runIn(outside, "Use one child")).resolves.toMatchObject({
      status: "completed",
    });
    expect(f.childResults.join("")).toContain("outside-only");
  } finally {
    await other.close();
    await f.close();
    await fixture.close();
  }
}, 60_000);
