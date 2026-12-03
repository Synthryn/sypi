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
  /** What this window wrote per profile and role: an unbound role is only taken out while it still holds that. */
  const written = new Map<string, Roles>();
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
      const mine = written.get(id) ?? {};
      const own = { ...overwritten.get(id) };
      for (const [role, value] of Object.entries(mine)) {
        if (role in roles) continue;
        const before = own[role];
        Reflect.deleteProperty(own, role);
        // The profile's value moved on since this window wrote it (a newer edit): that edit stays.
        if (!isDeepStrictEqual(held[role], value)) continue;
        if (before === undefined) Reflect.deleteProperty(next, role);
        else next[role] = before;
      }
      for (const role of Object.keys(roles)) {
        const current = held[role];
        if (current !== undefined && !(role in mine)) own[role] = current;
      }
      Object.assign(next, roles);
      if (!isDeepStrictEqual(next, held))
        await peer.setContextSettings(id, { updates: { modelRoles: JSON.stringify(next) } });
      // Remembered only once the draft took the write, so a failed one is retried from what it held.
      overwritten.set(id, own);
      written.set(id, roles);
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
      return rest;
    },
  };
}

/** The runtime status whose profile label follows the session served, which a profile switch changes. */
export function servedStatus(
  session: { readonly snapshot?: { readonly profile: { readonly label: string } } | undefined },
  fallback: string,
  workspace: string,
): { readonly profile: string; readonly workspace: string } {
  return {
    get profile() {
      return session.snapshot?.profile.label ?? fallback;
    },
    workspace,
  };
}
