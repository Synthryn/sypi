import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { Fixture, Window } from "./folder-runs.fixture.ts";

export const sessionOf = (window: Window) =>
  (window.opened["session"] as ControlObject)["id"] as string;

/** A window in a private session of its own. */
export async function privateWindow(f: Fixture, folder: string, name = "hidden"): Promise<Window> {
  const window = await f.window(name, folder);
  await window.rpc("client.window.policy.set", { privateSessions: true });
  const profileId = (window.opened["profile"] as ControlObject)["id"] as string;
  await window.rpc("client.session.create", { profileId });
  Object.assign(window.opened, await window.rpc("client.runtime.open"));
  return window;
}
