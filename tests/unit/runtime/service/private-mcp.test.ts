import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { gate } from "../sessions/child-work.fixture.ts";
import { targetOf, withFolders, type Fixture, type Window } from "./folder-runs.fixture.ts";
import { connectIn, profileOf, statusOf } from "./folder-mcp.fixture.ts";
import { privateWindow } from "./private-session.fixture.ts";

// A server's questions go to the window that wants the server, private or not.

const SERVER = fileURLToPath(new URL("../../../fixtures/mcp-revisions.mjs", import.meta.url));

/** Saves a server for every folder whose start asks for permission. */
async function save(f: Fixture, window: Window): Promise<string> {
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
  return profileId;
}

const asked = (window: Window) => window.notices.filter((notice) => notice.includes("bindings"));

it.each([
  { folder: "a", wants: "the ordinary" },
  { folder: "b", wants: "the ordinary" },
  { folder: "a", wants: "the private" },
  { folder: "b", wants: "the private" },
] as const)("$wants window is asked about a server it connects in $folder", async (choice) => {
  await withFolders(async (f) => {
    const hidden = await privateWindow(f, f.folders[choice.folder]);
    const other = await f.window("other", f.folders[choice.folder]);
    const profileId = await save(f, other);
    const [window, silent] = choice.wants === "the private" ? [hidden, other] : [other, hidden];
    for (const shown of [window, silent]) shown.notices.length = 0;
    const connecting = window.rpc("client.mcp.connection.connect", {
      profileId,
      serverId: "local",
    });
    await eventually(() => expect(asked(window)).toHaveLength(1));
    // What an ordinary session asks, every window hears.
    expect(asked(silent)).toHaveLength(window === hidden ? 0 : 1);
    await window.rpc("client.command.approval.decide", {
      target: targetOf(await f.commandAsked()),
      decision: "allow-once",
    });
    await connecting;
    expect(await statusOf(window, "local")).toBe("connected");
  });
});

it("a server asks an ordinary window before a private one that was entered later", async () => {
  const fixture = await httpRevisionFixture("2024-11-05");
  const question = "asks for your workspace folders";
  try {
    await withFolders(async (f) => {
      const other = await f.window("other", f.folders.b);
      await other.rpc("client.session.create", { profileId: profileOf(other) });
      await connectIn(other, "remote", fixture.endpoint, "project", "2024-11-05");
      const hidden = await privateWindow(f, f.folders.b);
      fixture.request("roots/list").catch(() => undefined);
      await eventually(() => expect(other.notices.join("\n")).toContain(question));
      expect(hidden.notices.join("\n")).not.toContain(question);
    });
  } finally {
    await fixture.close();
  }
});

it("a server used by a private run asks only the private window", async () => {
  const fixture = await httpRevisionFixture("2024-11-05");
  const question = "asks for your workspace folders";
  try {
    await withFolders(async (f) => {
      const hidden = await privateWindow(f, f.folders.b);
      await connectIn(hidden, "remote", fixture.endpoint, "project", "2024-11-05");
      const other = await f.window("other", f.folders.b);
      await other.rpc("client.session.create", { profileId: profileOf(other) });
      Object.assign(hidden.opened, await hidden.rpc("client.runtime.open"));
      const model = gate<void>();
      f.model.until = model.promise;
      await hidden.submit("attach: a secret");
      await eventually(() => expect(f.model.asked).toBe(1));
      fixture.request("roots/list").catch(() => undefined);
      await eventually(() => expect(hidden.notices.join("\n")).toContain(question));
      expect(other.notices.join("\n")).not.toContain(question);
      model.resolve();
    });
  } finally {
    await fixture.close();
  }
});
