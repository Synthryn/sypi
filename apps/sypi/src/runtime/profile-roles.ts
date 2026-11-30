import { isDeepStrictEqual } from "node:util";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { parseRoleSetting } from "../../../../packages/runtime/src/profiles/model-roles.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { RuntimePolicy } from "./connect-shared.ts";
import { failure, type ControlResult } from "./control.ts";

type Peer = Pick<RemoteProfilePeer, "loadDraft" | "setContextSettings">;
type Roles = RuntimePolicy["modelRoles"];

/**
 * Model roles belong to a profile, never to the whole runtime: the roles the settings bind are
 * written into the draft of the profile this window is attached to (the runtime then reads them
 * from the snapshot it admits a run with), and into no other profile or window. Roles the profile
 * already holds stay unless a setting binds the same role; one this window wrote and the settings
 * no longer bind is taken out again.
 */
export function profileRoles(peer: Peer, profile: () => string | undefined) {
  let wanted: Roles = {};
  let done = "";
  let turn: Promise<unknown> = Promise.resolve();
  const written = new Map<string, readonly string[]>();
  /** The profile's own value of a role this window overwrote, put back when the settings stop binding it. */
  const overwritten = new Map<string, Record<string, Roles[string]>>();
  const apply = async (): Promise<ControlResult> => {
    const id = profile();
    if (id === undefined) return { ok: true };
    const roles = wanted;
    const key = `${id}\n${JSON.stringify(roles)}`;
    if (key === done) return { ok: true };
    try {
      const stored = (await peer.loadDraft(id)).sections.context.values["modelRoles"];
      // The snapshot moved to another profile while its draft loaded: that profile gets its own turn.
      if (profile() !== id) return { ok: true };
      const held: Roles = (typeof stored === "string" ? parseRoleSetting(stored) : undefined) ?? {};
      const next: Record<string, Roles[string]> = { ...held };
      const mine = written.get(id) ?? [];
      const own = overwritten.get(id) ?? {};
      for (const role of mine) {
        if (role in roles) continue;
        const before = own[role];
        if (before === undefined) Reflect.deleteProperty(next, role);
        else next[role] = before;
        Reflect.deleteProperty(own, role);
      }
      for (const role of Object.keys(roles)) {
        const current = held[role];
        if (current !== undefined && !mine.includes(role)) own[role] = current;
      }
      overwritten.set(id, own);
      Object.assign(next, roles);
      written.set(id, Object.keys(roles));
      if (!isDeepStrictEqual(next, held))
        await peer.setContextSettings(id, { updates: { modelRoles: JSON.stringify(next) } });
      done = key;
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  };
  /** Writes the roles into the attached profile's draft once per profile and per change. */
  const sync = (): Promise<ControlResult> => {
    const run = turn.then(apply);
    turn = run;
    return run;
  };
  return {
    sync,
    /** Keeps the roles for the profile and returns the policy the runtime itself is told. */
    split(policy: RuntimePolicy): ControlObject {
      const { modelRoles, ...rest } = policy;
      wanted = modelRoles;
      void sync();
      return rest as unknown as ControlObject;
    },
  };
}
