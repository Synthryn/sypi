import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { withFolders, type Window } from "./folder-runs.fixture.ts";
import { ASKS_ON_ATTACH, attach, installPlugin, permitPlugin } from "./plugin-at-work.fixture.ts";
import { privateWindow, sessionOf } from "./private-session.fixture.ts";

const PENDING = "runtime.plugin.approval.pending";

/** What `window` was sent of `event` that says `text`. */
const told = (window: Window, event: string, text: string) =>
  window.notices.filter((notice, at) => window.heard[at] === event && notice.includes(text));

/**
 * The question about the page of the session `id`, as `window` was sent it. The plugin is told of one
 * window at a time, so what it asks about earlier ones is denied first.
 */
function question(window: Window, id: string) {
  const denied = new Set<unknown>();
  return eventually(async () => {
    const [asked] = told(window, PENDING, id);
    if (asked !== undefined) return JSON.parse(asked) as ControlObject;
    for (const notice of told(window, PENDING, "approvalId")) {
      const approval = JSON.parse(notice) as ControlObject;
      if (denied.has(approval["approvalId"])) continue;
      denied.add(approval["approvalId"]);
      await window.rpc("client.plugin.approval.decide", { approval, decision: "deny" });
    }
    throw new Error("not asked");
  });
}

it("what a plugin asks when a window comes to a private session stays with that window", async () => {
  await withFolders(async (f) => {
    await installPlugin(f, [ASKS_ON_ATTACH]);
    const other = await f.window("other", f.folders.a);
    await permitPlugin(other);
    await attach(other, "other-plugins"); // it runs now, and hears who comes
    const hidden = await privateWindow(f, f.folders.a);
    const id = sessionOf(hidden);
    const approval = await question(hidden, id);
    const heard = () =>
      other.heard.filter((_, at) => other.notices[at]?.includes(approval["approvalId"] as string));

    // Opening again sends a window the questions that wait.
    await other.rpc("client.runtime.open");
    await other.rpc("client.queue.snapshot");
    expect(heard()).toEqual([]);
    await expect(other.rpc("client.plugin.approval.offers.get", { approval })).rejects.toThrow(
      "session is unavailable",
    );
    await expect(
      other.rpc("client.plugin.approval.decide", { approval, decision: "deny" }),
    ).rejects.toThrow("session is unavailable");

    await hidden.rpc("client.plugin.approval.decide", { approval, decision: "allow-once" });
    await eventually(() => expect(told(hidden, "runtime.plugin.url.open", id)).toHaveLength(1));
    await other.rpc("client.queue.snapshot");
    expect(heard()).toEqual([]);
    expect(hidden.heard).toContain("runtime.plugin.approval.resolved");
    expect(hidden.heard).toContain("runtime.consent.resolved");
  });
});

it("what it asks when a window comes to an ordinary session still reaches every window", async () => {
  await withFolders(async (f) => {
    await installPlugin(f, [ASKS_ON_ATTACH]);
    const other = await f.window("other", f.folders.a);
    await permitPlugin(other);
    await attach(other, "other-plugins"); // it runs now, and hears who comes
    const second = await f.window("second", f.folders.a);
    await second.rpc("client.session.create", {
      profileId: (second.opened["profile"] as ControlObject)["id"] as string,
    });
    Object.assign(second.opened, await second.rpc("client.runtime.open"));
    const approval = await question(other, sessionOf(second));
    await other.rpc("client.plugin.approval.decide", { approval, decision: "deny" });
    await eventually(() => expect(second.heard).toContain("runtime.plugin.approval.resolved"));
  });
});
