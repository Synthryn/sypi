import { expect, it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { eventually } from "../../../helpers/eventually.ts";
import { gate } from "../sessions/child-work.fixture.ts";
import { connectIn, methodOf, profileOf } from "./folder-mcp.fixture.ts";
import { type Fixture, type Window, withFolders } from "./folder-runs.fixture.ts";

// A message kept over a restart resumes with the MCP tools of the folder it was sent in.

const rowOf = async (window: Window, text: string) =>
  ((await window.rpc("client.queue.snapshot"))["rows"] as ControlObject[]).find(
    (row) => row["text"] === text,
  );

/** Sends "call:mcp" behind a turn that is then stopped, so it waits until it is resumed. */
async function leaveWaiting(f: Fixture, window: Window) {
  const model = gate<void>();
  f.model.until = model.promise;
  await window.submit("wait");
  await eventually(() => expect(f.model.asked).toBe(1));
  await window.submit("call:mcp");
  const { status: _status, ...running } = (await window.rpc("client.runtime.open"))[
    "activeStop"
  ] as ControlObject;
  await window.rpc("client.session.stop", running);
  model.resolve();
  f.model.until = undefined;
  await eventually(async () =>
    expect(await rowOf(window, "wait")).toMatchObject({ state: "cancelled" }),
  );
}

/** Resumes the message, allows its tool call and waits until its turn is over. */
async function resume(window: Window) {
  const row = await rowOf(window, "call:mcp");
  expect(row).toMatchObject({ state: "suspended" });
  await window.rpc("client.queue.resume", {
    scope: row?.["scope"] ?? null,
    expectedVersion: row?.["version"] ?? null,
  });
  const approval = await eventually(() => {
    const at = window.heard.indexOf("runtime.mcp.approval.pending");
    expect(at).toBeGreaterThanOrEqual(0);
    return JSON.parse(window.notices[at] ?? "{}") as ControlObject;
  });
  await window.rpc("client.mcp.approval.decide", { approval, decision: "allow-once" });
  await eventually(async () =>
    expect(await rowOf(window, "call:mcp")).toMatchObject({ state: "completed" }),
  );
}

it.each([
  { sent: "b", servers: ["b"], what: "a second folder's message, with a server only there" },
  { sent: "a", servers: ["a"], what: "the launch folder's message" },
  { sent: "b", servers: ["a", "b"], what: "a second folder's message, with a namesake elsewhere" },
  {
    sent: "a",
    servers: ["a", "b"],
    what: "the launch folder's message, with a namesake elsewhere",
  },
] as const)("$what resumes with its own folder's MCP tool", async ({ sent, servers }) => {
  const fixtures = {
    a: await httpRevisionFixture("2025-11-25"),
    b: await httpRevisionFixture("2025-11-25"),
  };
  const calls = (folder: "a" | "b") =>
    fixtures[folder].messages.filter((message: unknown) => methodOf(message) === "tools/call")
      .length;
  try {
    await withFolders(async (f) => {
      const before = {
        a: await f.window("window-a", f.folders.a),
        b: await f.window("window-b", f.folders.b),
      };
      for (const folder of servers)
        await connectIn(before[folder], "same", fixtures[folder].endpoint);
      await leaveWaiting(f, before[sent]);
      await f.restart(f.folders.a);
      const after = {
        a: await f.window("window-a", f.folders.a),
        b: await f.window("window-b", f.folders.b),
      };
      for (const folder of servers)
        await after[folder].rpc("client.mcp.connection.connect", {
          profileId: profileOf(after[folder]),
          serverId: "same",
        });
      await resume(after[sent]);
      expect({ a: calls("a"), b: calls("b") }).toEqual({ a: 0, b: 0, [sent]: 1 });
    });
  } finally {
    await fixtures.a.close();
    await fixtures.b.close();
  }
});
