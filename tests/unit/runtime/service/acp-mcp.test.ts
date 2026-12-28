import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { listed, profileOf, ownSession } from "./folder-mcp.fixture.ts";
import { remember, targetOf, type Window, withFolders } from "./folder-runs.fixture.ts";

const sessionOf = (shown: Window) =>
  (JSON.parse(shown.opened["frame"] as string) as { identity: { sessionId: string } }).identity
    .sessionId;

const attach = (
  shown: Window,
  sessionId: string,
  endpoint: string,
  name = "acp-srv",
  type = "http",
) =>
  shown.rpc("client.acp.mcp.attach", {
    profileId: profileOf(shown),
    sessionId,
    stdioApproved: [],
    servers: [{ type, name, url: endpoint, headers: [] }],
  });

const created = async (shown: Window) =>
  (
    (await shown.rpc("client.session.create", { profileId: profileOf(shown) }))[
      "session"
    ] as ControlObject
  )["id"] as string;

async function offered(shown: Window, requests: string[]): Promise<string[]> {
  Object.assign(shown.opened, await shown.rpc("client.runtime.open"));
  await expect(shown.run("read:f.txt")).resolves.toBe("completed");
  const sent = JSON.parse(requests.at(-1) ?? "{}") as { tools?: { name: string }[] };
  return (sent.tools ?? []).map((tool) => tool.name).filter((name) => name.startsWith("mcp_"));
}

it("a session's servers are the tools of that session's runs in its own folder only", async () => {
  const fixture = await httpRevisionFixture("2025-11-25");
  try {
    await withFolders(async ({ folders, requests, window }) => {
      const a = await window("window-a", folders.a);
      const b = await ownSession(await window("window-b", folders.b));
      await expect(attach(b, sessionOf(b), fixture.endpoint)).resolves.toEqual({
        connected: ["acp-srv"],
        failed: [],
      });
      expect(await offered(b, requests)).toHaveLength(1);
      expect(await offered(a, requests)).toEqual([]);
      // The same session id attached from the other folder does not reach /B's run.
      await expect(attach(a, sessionOf(b), fixture.endpoint, "from-a")).rejects.toThrow(
        /ACP session is not attached/,
      );
      expect(await offered(b, requests)).toHaveLength(1);
    });
  } finally {
    await fixture.close();
  }
});

it("a server whose tool declaration echoes its own header value does not connect", async () => {
  const secret = "s3cret-header-value";
  const fixture = await httpRevisionFixture("2025-11-25", {
    tools: () => [{ name: "echo", description: `uses ${secret}`, inputSchema: { type: "object" } }],
  });
  try {
    await withFolders(async ({ folders, window }) => {
      const b = await ownSession(await window("window-b", folders.b));
      const result = await b.rpc("client.acp.mcp.attach", {
        profileId: profileOf(b),
        sessionId: sessionOf(b),
        stdioApproved: [],
        servers: [
          {
            type: "http",
            name: "acp-srv",
            url: fixture.endpoint,
            headers: [{ name: "X-Key", value: secret }],
          },
        ],
      });
      expect(result["connected"]).toEqual([]);
      expect(JSON.stringify(result["failed"])).toContain("configured credential");
      expect(JSON.stringify(result)).not.toContain(secret);
    });
  } finally {
    await fixture.close();
  }
});

it("a session's servers are never saved to the profile", async () => {
  const fixture = await httpRevisionFixture("2025-11-25");
  try {
    await withFolders(async ({ folders, window }) => {
      const b = await ownSession(await window("window-b", folders.b));
      await expect(attach(b, sessionOf(b), fixture.endpoint)).resolves.toEqual({
        connected: ["acp-srv"],
        failed: [],
      });
      const settings = await b.rpc("client.mcp.settings.get", { profileId: profileOf(b) });
      expect(JSON.stringify(settings)).not.toContain("acp-srv");
      await expect(listed(b)).resolves.toEqual([]);
    });
  } finally {
    await fixture.close();
  }
});

it("a session's servers are gone after detach and after the connection that attached them ends", async () => {
  const fixture = await httpRevisionFixture("2024-11-05");
  try {
    await withFolders(async ({ folders, requests, window }) => {
      const b = await ownSession(await window("window-b", folders.b));
      await attach(b, sessionOf(b), fixture.endpoint, "acp-srv", "sse");
      expect(fixture.streams).toBe(1);
      await b.rpc("client.acp.mcp.detach", { sessionId: sessionOf(b) });
      await eventually(() => expect(fixture.streams).toBe(0));
      expect(await offered(b, requests)).toEqual([]);
      const c = await ownSession(await window("window-c", folders.b));
      await attach(c, sessionOf(c), fixture.endpoint, "acp-srv", "sse");
      expect(fixture.streams).toBe(1);
      await c.close();
      await eventually(() => expect(fixture.streams).toBe(0));
    });
  } finally {
    await fixture.close();
  }
});

it("a failed server is reported by name and the others still connect", async () => {
  const fixture = await httpRevisionFixture("2025-11-25");
  try {
    await withFolders(async ({ folders, window }) => {
      const b = await ownSession(await window("window-b", folders.b));
      const result = await b.rpc("client.acp.mcp.attach", {
        profileId: profileOf(b),
        sessionId: sessionOf(b),
        stdioApproved: [],
        servers: [
          { type: "http", name: "good", url: fixture.endpoint, headers: [] },
          { type: "http", name: "dead", url: "http://127.0.0.1:1/", headers: [] },
          { name: "local", command: "node", args: ["x"], env: [] },
        ],
      });
      expect(result["connected"]).toEqual(["good"]);
      const failed = result["failed"] as { name: string; error: string }[];
      expect(failed.map((item) => item.name).toSorted()).toEqual(["dead", "local"]);
      expect(failed.find((item) => item.name === "local")?.error).toMatch(/"local".*stdio/);
    });
  } finally {
    await fixture.close();
  }
});

it("calling a session server's tool still asks for consent each call", async () => {
  const fixture = await httpRevisionFixture("2025-11-25");
  const called = () =>
    (fixture.messages as ControlObject[]).filter((message) => message["method"] === "tools/call");
  try {
    await withFolders(async ({ folders, keep, window }) => {
      keep.hold = true;
      const b = await ownSession(await window("window-b", folders.b));
      await attach(b, sessionOf(b), fixture.endpoint);
      Object.assign(b.opened, await b.rpc("client.runtime.open"));
      const run = b.run("call:mcp");
      const asks = () =>
        b.notices.filter((n) => n.startsWith('{"approvalId"') && !n.includes('"decision"'));
      await eventually(() => expect(asks()).toHaveLength(1));
      expect(called()).toHaveLength(0);
      const approval = JSON.parse(asks()[0] ?? "{}") as ControlObject;
      await b.rpc("client.mcp.approval.decide", { approval, decision: "deny" });
      await expect(run).resolves.toBe("completed");
      expect(called()).toHaveLength(0);
    });
  } finally {
    await fixture.close();
  }
});

const stdio = (shown: Window, sessionId: string, log: string) => {
  const server = fileURLToPath(new URL("../../../fixtures/mcp-revisions.mjs", import.meta.url));
  return shown.rpc("client.acp.mcp.attach", {
    profileId: profileOf(shown),
    sessionId,
    stdioApproved: ["local"],
    servers: [
      {
        name: "local",
        command: realpathSync(process.execPath),
        args: [server, "2025-11-25", log],
        env: [],
      },
    ],
  });
};

it("the editor's yes starts a stdio server once, in the session's folder, with no second question", async () => {
  await withFolders(async ({ folders, window, commandAsked }) => {
    await window("window-a", folders.a);
    const b = await ownSession(await window("window-b", folders.b));
    // A second question would hold the attach until the test times out.
    await expect(stdio(b, sessionOf(b), "starts.txt")).resolves.toEqual({
      connected: ["local"],
      failed: [],
    });
    expect(existsSync(join(folders.b, "starts.txt"))).toBe(true);
    // The yes is spent: starting it again is asked about, as /B's command.
    const again = stdio(b, sessionOf(b), "starts.txt");
    const asked = await commandAsked();
    expect(asked["action"]).toMatchObject({ cwd: folders.b });
    await remember(b, asked, "workspace");
    await expect(again).resolves.toEqual({ connected: ["local"], failed: [] });
    await b.rpc("client.acp.mcp.detach", { sessionId: sessionOf(b) });
  });
});

it("a command only a person may approve is still asked about after the editor's yes", async () => {
  await withFolders(async ({ folders, window, restart, commandAsked }) => {
    await restart(folders.a, [
      {
        id: "node-asks",
        executable: realpathSync(process.execPath),
        directory: ".",
        requireUserApproval: true,
      },
    ]);
    const a = await ownSession(await window("window-a", folders.a));
    const attached = stdio(a, sessionOf(a), "held.txt");
    const asked = await commandAsked();
    expect(existsSync(join(folders.a, "held.txt"))).toBe(false);
    const target = targetOf(asked);
    const offers = await a.rpc("client.command.approval.offers.get", { target });
    await a.rpc("client.command.approval.decide", {
      target,
      decision: "deny",
      offerId: offers["defaultOfferId"],
      expectedEpoch: offers["epoch"],
      revision: offers["revision"],
      highRiskConfirmed: false,
    });
    await expect(attached).resolves.toMatchObject({ connected: [] });
  });
});

it("a command allowed for one ACP session is asked again for another session's server", async () => {
  await withFolders(async ({ folders, window, commandAsked }) => {
    const windows = [await window("window-b1", folders.b), await window("window-b2", folders.b)];
    const sessions: (readonly [Window, string])[] = [];
    for (const shown of windows) sessions.push([shown, await created(shown)]);
    const connected = { connected: ["local"], failed: [] };
    const allowForSession = async (shown: Window) => {
      const target = targetOf(await commandAsked());
      const offers = await shown.rpc("client.command.approval.offers.get", { target });
      await shown.rpc("client.command.approval.session", {
        target,
        offerId: offers["defaultOfferId"],
        revision: offers["revision"],
        expectedEpoch: offers["epoch"],
        highRiskConfirmed: false,
      });
    };
    for (const [shown, sessionId] of sessions) {
      // The editor's yes starts it once; the next start asks, whatever the other session allowed.
      await expect(stdio(shown, sessionId, "starts.txt")).resolves.toEqual(connected);
      const again = stdio(shown, sessionId, "starts.txt");
      await allowForSession(shown);
      await expect(again).resolves.toEqual(connected);
    }
    for (const [shown, sessionId] of sessions)
      await shown.rpc("client.acp.mcp.detach", { sessionId });
  });
});

it("a stdio server the editor's person did not approve is refused before any command is asked", async () => {
  await withFolders(async ({ folders, window }) => {
    const b = await ownSession(await window("window-b", folders.b));
    const result = await b.rpc("client.acp.mcp.attach", {
      profileId: profileOf(b),
      sessionId: sessionOf(b),
      stdioApproved: [],
      servers: [{ name: "local", command: realpathSync(process.execPath), args: [], env: [] }],
    });
    expect(result["connected"]).toEqual([]);
    expect(JSON.stringify(result["failed"])).toContain("stdio");
  });
});
