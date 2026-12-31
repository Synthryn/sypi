import type { GrantsConfig } from "../../config/domains/grants.ts";
import {
  READ_ONLY_RUNS,
  type GrantRecord,
  type GrantsSource,
  type ProfileGrants,
  type UnattendedRuns,
} from "../../runtime/grants.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";
import { describeName } from "./describe.ts";

interface GrantsState {
  readonly open: boolean;
  readonly status: "idle" | "loading" | "ready" | "failed";
  /** The profile whose grants are listed: not necessarily the one the runtime serves. */
  readonly profileId: string | undefined;
  /** What that profile is called, for display. */
  readonly profileName: string | undefined;
  /** The list as the runtime sent it; a revoke names exactly this one. */
  readonly view: ProfileGrants | undefined;
  /** What scheduled and heartbeat runs may do with nobody there, as the profile holds it. */
  readonly unattended: UnattendedRuns;
  readonly error: string | undefined;
  readonly notice: string | undefined;
  /** A revoke got no answer: nothing more is sent until the list is read again. */
  readonly unconfirmed: boolean;
  /** Forgetting everything waits for the user's answer. */
  readonly forgetting: boolean;
}

const START: GrantsState = {
  open: false,
  status: "idle",
  profileId: undefined,
  profileName: undefined,
  view: undefined,
  unattended: READ_ONLY_RUNS,
  error: undefined,
  notice: undefined,
  unconfirmed: false,
  forgetting: false,
};

export interface Grants {
  readonly state: Store<GrantsState>;
  /** List `profileId`'s grants, or those of the profile the runtime serves. */
  readonly open: (profileId?: string) => Promise<void>;
  readonly close: () => void;
  readonly refresh: () => Promise<void>;
  readonly revoke: (grant: GrantRecord) => Promise<void>;
  /** Asks before revoking every active grant; nothing is revoked until `confirmForget`. */
  readonly requestForget: () => void;
  readonly cancelForget: () => void;
  readonly confirmForget: () => Promise<void>;
  /** Choose what unattended runs may do; runs admitted from now on follow it. */
  readonly setMode: (mode: UnattendedRuns["mode"]) => Promise<void>;
  /** Add `grant` to, or take it off, the list a pre-approved unattended run may act on. */
  readonly toggleApproved: (grant: GrantRecord) => Promise<void>;
  /** Add `key` (`origin/id`) to, or take it off, the packages whose wakes may run pre-approved. */
  readonly togglePackage: (key: string) => Promise<void>;
}

/** The packages preselected when pre-approved is first chosen: the `unattendedDefaultPackages` setting. */
export const defaultPackages = (config: GrantsConfig): readonly string[] =>
  config.unattendedDefaultPackages
    .split(",")
    .map((key) => key.trim())
    .filter((key) => key !== "");

/** The packages whose wakes run pre-approved once that is chosen: those listed, else the defaults. */
export const preApprovedPackages = (
  { packages = [] }: UnattendedRuns,
  config: GrantsConfig,
): readonly string[] => (packages.length === 0 ? defaultPackages(config) : packages);

export function createGrants(source: GrantsSource, config: () => GrantsConfig): Grants {
  const state = createStore<GrantsState>(START);
  const patch = (next: Partial<GrantsState>): void => state.set((s) => ({ ...s, ...next }));
  const refresh = async (): Promise<void> => {
    const profileId = state.get().profileId ?? source.profile();
    // Before the runtime serves a profile there is nothing to list yet: wait for it, not fail.
    if (profileId === undefined) return patch({ status: "loading", error: undefined });
    // A page that remounts (scrolled out of a list and back) re-reads without blanking what it shows:
    // a card that vanishes for a moment shrinks the list under the reader.
    patch({
      ...(state.get().status === "ready" ? {} : { status: "loading" as const }),
      profileId,
      profileName: source.profileName(profileId),
    });
    const listing = await source.list(profileId);
    // One profile call at a time: opening the draft supersedes a reply still in flight.
    const unattended = listing.ok ? await source.unattended(profileId) : undefined;
    if (state.get().profileId !== profileId) return;
    if (listing.ok)
      patch({
        status: "ready",
        view: listing.view,
        unattended: unattended?.ok ? unattended.value : READ_ONLY_RUNS,
        error: unattended?.ok === false ? unattended.reason : undefined,
        unconfirmed: false,
      });
    else patch({ status: "failed", view: undefined, error: listing.reason });
  };
  const saveUnattended = async (next: UnattendedRuns): Promise<void> => {
    const { profileId } = state.get();
    if (profileId === undefined) return;
    const saved = await source.setUnattended(profileId, next);
    if (saved.ok)
      patch({ unattended: saved.value, error: undefined, notice: config().unattendedSaved });
    else
      patch({
        error: fill(config().unattendedFailed, { reason: saved.reason }),
        notice: undefined,
      });
  };
  const revoke = async (grant: GrantRecord): Promise<void> => {
    const { view, unconfirmed } = state.get();
    if (view === undefined || unconfirmed) return;
    const listing = await source.revoke(view, grant);
    if (listing.ok)
      patch({
        view: listing.view,
        error: undefined,
        notice: fill(config().revokedNotice, {
          name: describeName(grant.selector),
          id: grant.id,
        }),
      });
    else
      patch({
        unconfirmed: true,
        notice: undefined,
        error: fill(config().unconfirmed, { reason: listing.reason }),
      });
  };
  return {
    state,
    refresh,
    async open(profileId) {
      patch({ ...START, open: true, profileId: profileId ?? source.profile() });
      await refresh();
    },
    close: () => patch({ open: false }),
    revoke,
    requestForget() {
      const { view, unconfirmed } = state.get();
      if (view === undefined || unconfirmed) return;
      if (view.grants.some((grant) => grant.status === "active")) patch({ forgetting: true });
    },
    cancelForget: () => patch({ forgetting: false }),
    async confirmForget() {
      const { view } = state.get();
      patch({ forgetting: false });
      if (view === undefined) return;
      const active = view.grants.filter((grant) => grant.status === "active");
      let done = 0;
      for (const grant of active) {
        const before = state.get().view;
        await revoke(grant);
        if (state.get().unconfirmed || state.get().view === before) break;
        done++;
      }
      if (done < active.length) {
        patch({ notice: fill(config().forgetPartialNotice, { done, count: active.length }) });
      } else {
        patch({ notice: fill(config().forgetDoneNotice, { count: done }) });
      }
    },
    setMode(mode) {
      const { unattended } = state.get();
      // Choosing pre-approved with no package listed yet preselects the defaults; the list stays editable.
      const packages =
        mode === "pre-approved" ? preApprovedPackages(unattended, config()) : unattended.packages;
      return saveUnattended({
        ...unattended,
        mode,
        ...(packages === undefined ? {} : { packages }),
      });
    },
    togglePackage(key) {
      const { unattended } = state.get();
      const listed = unattended.packages ?? [];
      return saveUnattended({
        ...unattended,
        packages: listed.includes(key) ? listed.filter((id) => id !== key) : [...listed, key],
      });
    },
    toggleApproved(grant) {
      const { unattended } = state.get();
      const listed = unattended.grantIds.includes(grant.id);
      return saveUnattended({
        ...unattended,
        grantIds: listed
          ? unattended.grantIds.filter((id) => id !== grant.id)
          : [...unattended.grantIds, grant.id],
      });
    },
  };
}
