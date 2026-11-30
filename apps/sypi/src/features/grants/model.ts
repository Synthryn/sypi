import type { GrantsConfig } from "../../config/domains/grants.ts";
import type { GrantRecord, GrantsSource, ProfileGrants } from "../../runtime/grants.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../session-commands/model.ts";

export interface GrantsState {
  readonly open: boolean;
  readonly status: "idle" | "loading" | "ready" | "failed";
  /** The profile whose grants are listed: not necessarily the one the runtime serves. */
  readonly profileId: string | undefined;
  /** The list as the runtime sent it; a revoke names exactly this one. */
  readonly view: ProfileGrants | undefined;
  readonly error: string | undefined;
  readonly notice: string | undefined;
  /** A revoke got no answer: nothing more is sent until the list is read again. */
  readonly unconfirmed: boolean;
}

const START: GrantsState = {
  open: false,
  status: "idle",
  profileId: undefined,
  view: undefined,
  error: undefined,
  notice: undefined,
  unconfirmed: false,
};

export interface Grants {
  readonly state: Store<GrantsState>;
  /** List `profileId`'s grants, or those of the profile the runtime serves. */
  readonly open: (profileId?: string) => Promise<void>;
  readonly close: () => void;
  readonly refresh: () => Promise<void>;
  readonly revoke: (grant: GrantRecord) => Promise<void>;
}

export function createGrants(source: GrantsSource, config: () => GrantsConfig): Grants {
  const state = createStore<GrantsState>(START);
  const patch = (next: Partial<GrantsState>): void => state.set((s) => ({ ...s, ...next }));
  const refresh = async (): Promise<void> => {
    const profileId = state.get().profileId ?? source.profile();
    if (profileId === undefined) return patch({ status: "failed", error: "no profile is open" });
    patch({ status: "loading", profileId });
    const listing = await source.list(profileId);
    if (state.get().profileId !== profileId) return;
    if (listing.ok)
      patch({ status: "ready", view: listing.view, error: undefined, unconfirmed: false });
    else patch({ status: "failed", view: undefined, error: listing.reason });
  };
  return {
    state,
    refresh,
    async open(profileId) {
      patch({ ...START, open: true, profileId: profileId ?? source.profile() });
      await refresh();
    },
    close: () => patch({ open: false }),
    async revoke(grant) {
      const { view, unconfirmed } = state.get();
      if (view === undefined || unconfirmed) return;
      const listing = await source.revoke(view, grant);
      if (listing.ok)
        patch({
          view: listing.view,
          error: undefined,
          notice: fill(config().revokedNotice, { id: grant.id }),
        });
      else
        patch({
          unconfirmed: true,
          notice: undefined,
          error: fill(config().unconfirmed, { reason: listing.reason }),
        });
    },
  };
}
