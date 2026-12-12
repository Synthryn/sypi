import type {
  ProfileGrants,
  RemoteProfilePeerWithTransfer as Peer,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import type { GrantRecord } from "../../../../packages/runtime/src/permissions/grants.ts";
import type { Starter, StarterOffer } from "../../../../packages/runtime/src/service/grants.ts";
import {
  READ_ONLY_RUNS,
  unattendedRunsOf,
  type UnattendedRuns,
} from "../../../../packages/runtime/src/profiles/unattended.ts";
import { reread } from "./reread.ts";

export { READ_ONLY_RUNS, type UnattendedRuns };
export type { GrantRecord, ProfileGrants, Starter, StarterOffer };

export type GrantsListing =
  | { readonly ok: true; readonly view: ProfileGrants }
  | { readonly ok: false; readonly reason: string };

export type StarterStart =
  | { readonly ok: true; readonly profileId: string; readonly offer: StarterOffer }
  | { readonly ok: false; readonly reason: string };

export type UnattendedListing =
  | { readonly ok: true; readonly value: UnattendedRuns }
  | { readonly ok: false; readonly reason: string };

/** The permissions the runtime holds for a profile, and the starter set a new profile may ask for. */
export interface GrantsSource {
  /** The profile the runtime serves now; `undefined` while none is open. */
  profile(): string | undefined;
  /** The name `profileId` goes by, when the runtime knows it. */
  profileName(profileId: string): string | undefined;
  /** The grants in effect for `profileId`, with the identity a later revoke must present. */
  list(profileId: string): Promise<GrantsListing>;
  /** Revoke `grant` of the list `displayed`; refuses when the runtime's list moved on since. */
  revoke(displayed: ProfileGrants, grant: GrantRecord): Promise<GrantsListing>;
  /**
   * Create a profile named `name` that asks for `starter`'s grants and make it the active one.
   * Nothing is granted: the offer lists what would be, and `confirm` is the person's consent.
   */
  start(name: string, starter: Starter): Promise<StarterStart>;
  confirm(offer: StarterOffer): Promise<GrantsListing>;
  /** Delete a profile `start` made whose offer was never confirmed, once another one took its place. */
  discard(
    profileId: string,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }>;
  /** What scheduled and heartbeat runs may do with nobody there; read from the profile's draft. */
  unattended(profileId: string): Promise<UnattendedListing>;
  /** Save the setting with the profile; runs admitted later follow it, runs already admitted keep theirs. */
  setUnattended(profileId: string, value: UnattendedRuns): Promise<UnattendedListing>;
}

const UNAVAILABLE = "this runtime does not manage permissions";

export function unavailableGrants(): GrantsSource {
  const refused = (): Promise<{ ok: false; reason: string }> =>
    Promise.resolve({ ok: false, reason: UNAVAILABLE });
  return {
    profile: () => undefined,
    profileName: () => undefined,
    list: refused,
    revoke: refused,
    start: refused,
    confirm: refused,
    discard: refused,
    unattended: refused,
    setUnattended: refused,
  };
}

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : "the runtime refused the request";

const draftUnattended = (peer: Peer, profileId: string): UnattendedRuns =>
  unattendedRunsOf(
    peer.resolveDraft(profileId).sections.pluginConfiguration.values["hostUnattended"],
  );

/** The runtime's grants over the private peer. */
export function peerGrants(peer: Peer, profile: () => string | undefined): GrantsSource {
  const listing = async (work: () => Promise<ProfileGrants>): Promise<GrantsListing> => {
    try {
      return { ok: true, view: await work() };
    } catch (error) {
      return { ok: false, reason: reasonOf(error) };
    }
  };
  return {
    profile,
    profileName: (profileId) => peer.listProfiles().find((entry) => entry.id === profileId)?.label,
    // Other readers of the profile (the editor, a workspace re-read) can supersede these replies.
    list: (profileId) => listing(() => reread(() => peer.listProfileGrants(profileId))),
    revoke: (displayed, grant) => listing(() => peer.revokeProfileGrant(displayed, grant)),
    async start(name, starter) {
      try {
        const created = await peer.createProfile(name, starter);
        if (created.status !== "created") return { ok: false, reason: created.error };
        const profileId = created.profile.id;
        await peer.selectProfile(profileId);
        await peer.loadDraft(profileId);
        return { ok: true, profileId, offer: await peer.getStarterOffer(profileId) };
      } catch (error) {
        return { ok: false, reason: reasonOf(error) };
      }
    },
    confirm: (offer) => listing(() => peer.confirmStarter(offer)),
    async discard(profileId) {
      try {
        await peer.deleteProfile(profileId);
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: reasonOf(error) };
      }
    },
    unattended: async (profileId) => {
      try {
        await reread(() => peer.openDraft(profileId));
        return { ok: true, value: draftUnattended(peer, profileId) };
      } catch (error) {
        return { ok: false, reason: reasonOf(error) };
      }
    },
    async setUnattended(profileId, value) {
      try {
        if (peer.setUnattendedRuns === undefined) return { ok: false, reason: UNAVAILABLE };
        await peer.openDraft(profileId);
        // The runtime saves this setting by itself; other unsaved edits in the draft stay unsaved.
        await peer.setUnattendedRuns(profileId, value);
        return { ok: true, value: draftUnattended(peer, profileId) };
      } catch (error) {
        return { ok: false, reason: reasonOf(error) };
      }
    },
  };
}

/** What the in-memory grants hold; `failNext` makes the next revoke fail, as a lost reply does. */
export interface InMemoryGrants extends GrantsSource {
  failNext(message: string): void;
  /** Grants the person revoked, by id, in order. */
  readonly revoked: readonly string[];
  /** Profiles `discard` deleted, in order. */
  readonly discarded: readonly string[];
}

export function inMemoryGrants(options: {
  readonly profile: string;
  /** The profile the runtime serves, when it is not the one whose grants are held. */
  readonly active?: string;
  readonly grants?: readonly GrantRecord[];
  /** What a starter asks for: the offer a `start` returns. */
  readonly offer?: (profileId: string, starter: Starter) => StarterOffer;
}): InMemoryGrants {
  let current = options.active ?? options.profile;
  let view: ProfileGrants = {
    profileId: options.profile,
    incarnation: "incarnation",
    epoch: 1,
    legacySources: [],
    grants: [...(options.grants ?? [])],
  };
  let failure: string | undefined;
  let unattended: UnattendedRuns = READ_ONLY_RUNS;
  const revoked: string[] = [];
  const discarded: string[] = [];
  const ok = (): GrantsListing => ({ ok: true, view });
  return {
    revoked,
    discarded,
    failNext: (message) => (failure = message),
    profile: () => current,
    profileName: (profileId) => profileId,
    list: () => Promise.resolve(ok()),
    unattended: () => Promise.resolve({ ok: true, value: unattended }),
    setUnattended(_profileId, value) {
      unattended = value;
      return Promise.resolve({ ok: true, value });
    },
    revoke(displayed, grant) {
      if (failure !== undefined) {
        const reason = failure;
        failure = undefined;
        return Promise.resolve({ ok: false, reason });
      }
      if (displayed.epoch !== view.epoch)
        return Promise.resolve({
          ok: false,
          reason: "the permissions changed; refresh and try again",
        });
      revoked.push(grant.id);
      view = {
        ...view,
        epoch: view.epoch + 1,
        grants: view.grants.map((row) =>
          row.id === grant.id
            ? { ...row, status: "revoked", revision: row.revision + 1, revokedAt: "now" }
            : row,
        ),
      };
      return Promise.resolve(ok());
    },
    start(name, starter) {
      if (options.offer === undefined)
        return Promise.resolve({ ok: false, reason: "no starter is offered" });
      current = name;
      view = { ...view, profileId: name, grants: [] };
      return Promise.resolve({ ok: true, profileId: name, offer: options.offer(name, starter) });
    },
    discard(profileId) {
      discarded.push(profileId);
      return Promise.resolve({ ok: true });
    },
    confirm(offer) {
      view = {
        ...view,
        epoch: view.epoch + 1,
        grants: offer.selectors.map((selector, at) => ({
          id: `starter-${at}`,
          schemaVersion: 1,
          profileId: offer.profileId,
          scope: { kind: "workspace", workspaceId: offer.workspaceId },
          family: selector.family,
          selector,
          status: "active",
          revision: 1,
          source: "starter",
          createdByConsentId: offer.id,
          createdAt: "now",
        })),
      };
      return Promise.resolve(ok());
    },
  };
}
