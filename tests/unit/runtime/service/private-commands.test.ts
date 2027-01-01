import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  DEFAULT_SESSION_CATALOG_QUERY,
  type SessionCatalogRow,
} from "../../../../packages/protocol/src/session-catalog.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { targetOf, withFolders, type Fixture, type Window } from "./folder-runs.fixture.ts";
import { privateWindow, sessionOf } from "./private-session.fixture.ts";

// A private session may hold nothing but `!` commands, and what they wrote is as private as a message.

const SECRET = "quokka";

/** Runs the user's own command and waits until it ended. */
async function shell(f: Fixture, window: Window, command: string) {
  await window.rpc("client.session.shell", { command, addToContext: false });
  const target = targetOf(await f.commandAsked());
  await window.rpc("client.command.approval.decide", { target, decision: "allow-once" });
  await eventually(async () => {
    const { transcript } = await window.rpc("client.runtime.open");
    expect(transcript).toMatchObject([{ tool: "shell", status: "completed" }]);
  });
}

async function listed(window: Window) {
  const query = { ...DEFAULT_SESSION_CATALOG_QUERY, view: "all" };
  const page = await window.rpc("client.session.catalog.page", { query });
  return page["sessions"] as unknown as SessionCatalogRow[];
}

const left = async (window: Window) => (await window.rpc("client.window.private.left"))["count"];

/** The files below `directory` that hold the secret. */
const holding = (directory: string) =>
  readdirSync(directory, { recursive: true, encoding: "utf8" }).filter((name) => {
    const path = join(directory, name);
    return statSync(path).isFile() && readFileSync(path).includes(SECRET);
  });

it("a private session with only commands is listed and counted after a crash, and deleted with them", async () => {
  await withFolders(async (f) => {
    await shell(f, await f.window("plain", f.folders.a), "echo ordinary");
    const hidden = await privateWindow(f, f.folders.a);
    await shell(f, hidden, `echo ${SECRET}`);
    const sessionId = sessionOf(hidden);
    let before: string[] = [];
    // Its window went away without erasing it.
    await f.restart(f.folders.a, undefined, (state) => (before = holding(state)));
    expect(before).not.toEqual([]);

    const other = await f.window("other", f.folders.a);
    expect(await left(other)).toBe(1);
    const rows = await listed(other);
    expect(rows).toMatchObject([
      { identity: { sessionId }, private: true, messages: 0, workspace: f.folders.a },
    ]);
    const values = { title: "left", pinned: true, archived: true };
    await expect(
      other.rpc("client.session.metadata.update", { sessionId, expectedRevision: "0", values }),
    ).resolves.toMatchObject({ status: "updated" });
    expect(await listed(other)).toMatchObject([{ identity: { sessionId }, metadata: values }]);

    await expect(other.rpc("client.session.delete", { sessionId })).resolves.toMatchObject({
      status: "deleted",
    });
    expect(await listed(other)).toEqual([]);
    expect(await left(other)).toBe(0);
    let after = before;
    await f.restart(f.folders.a, undefined, (state) => (after = holding(state)));
    expect(after).toEqual([]);
  });
});
