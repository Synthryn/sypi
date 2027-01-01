import { expect, it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { withFolders, type Fixture, type Window } from "./folder-runs.fixture.ts";

// A private window erases what it started, wherever it works by then, and nothing else.

const sessionOf = (window: Window) => (window.opened["session"] as ControlObject)["id"] as string;

/** A private window in a session of its own that holds one message. */
async function privateWindow(f: Fixture, name: string, folder: string) {
  const window = await f.window(name, folder);
  await window.rpc("client.window.policy.set", { privateSessions: true });
  const profileId = (window.opened["profile"] as ControlObject)["id"] as string;
  await window.rpc("client.session.create", { profileId });
  Object.assign(window.opened, await window.rpc("client.runtime.open"));
  await window.run(`attach: a secret of ${name}`);
  return window;
}

/** No time in which only the window that left a session may still use it. */
const LEFT = { privateReturnMs: 0 };

it("a private window deletes only private sessions of another folder", async () => {
  await withFolders(async (f) => {
    const plain = await f.window("plain", f.folders.b);
    await plain.run("attach: ordinary");
    const ordinary = sessionOf(plain);
    await plain.close();
    const there = await privateWindow(f, "there", f.folders.b);
    const secret = sessionOf(there);
    await there.close();
    const hidden = await privateWindow(f, "hidden", f.folders.a);
    await expect(hidden.rpc("client.session.delete", { sessionId: ordinary })).rejects.toThrow(
      "That chat works in",
    );
    await expect(hidden.rpc("client.session.delete", { sessionId: secret })).resolves.toMatchObject(
      { status: "deleted" },
    );
    const back = await f.window("back", f.folders.b);
    expect(sessionOf(back)).toBe(ordinary);
  }, LEFT);
});

it("a session is deleted or opened by the window that returns to it, never both", async () => {
  await withFolders(async (f) => {
    const other = await f.window("other", f.folders.a);
    const outcomes: unknown[] = [];
    // One of the two is sent first, then the other.
    for (const first of ["open", "delete"]) {
      const owner = await privateWindow(f, `owner-${first}`, f.folders.a);
      const sessionId = sessionOf(owner);
      await owner.close();
      const again = await f.window(`owner-${first}`, f.folders.a);
      const open = () =>
        again.rpc("client.session.open", { sessionId }).then(
          () => "opened",
          () => "gone",
        );
      const remove = async () =>
        (await other.rpc("client.session.delete", { sessionId }))["status"];
      const both =
        first === "open"
          ? await Promise.all([open(), remove()])
          : (await Promise.all([remove(), open()])).toReversed();
      outcomes.push(both);
      await again.close();
    }
    for (const both of outcomes)
      expect([
        ["opened", "refused"],
        ["gone", "deleted"],
      ]).toContainEqual(both);
  }, LEFT);
});
