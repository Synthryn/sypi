import type { GrantRecord, Starter, StarterOffer } from "../../runtime/grants.ts";
import type { ProfileAdmin } from "../../runtime/profile-admin.ts";
import type { ExternalItem, ExternalSource, ImportView } from "../../runtime/profile-transfer.ts";
import { fill } from "../../text/template.ts";
import { homedir } from "node:os";

/** What the starter, import and grants steps hold between steps. */
export interface Flow {
  /** Index into the starters on offer; 0 is the blank choice. */
  readonly choice: number;
  /** The profile a starter made, with the offer that lists what it would be granted. */
  readonly created: { readonly profileId: string; readonly offer: StarterOffer } | undefined;
  /** The grants in effect for the profile in use; `undefined` until read. */
  readonly grants: readonly GrantRecord[] | undefined;
  readonly confirmed: boolean;
  readonly path: string;
  readonly preview: ImportView | undefined;
  /** What other tools left on this machine; `undefined` until the import step read it. */
  readonly found: readonly ExternalSource[] | undefined;
  /** Ids of the found items picked for the preview. */
  readonly picked: readonly string[];
  /** The highlighted found item of the visible list; -1 while the path field has the keys. */
  readonly cursor: number;
  /** The permissions step lists the exact rules, not just the plain sentences. */
  readonly details: boolean;
}

export const START_FLOW: Flow = {
  choice: 0,
  created: undefined,
  grants: undefined,
  confirmed: false,
  path: "",
  preview: undefined,
  found: undefined,
  picked: [],
  cursor: -1,
  details: false,
};

/** `~` and a leading home folder written the way the scan names paths: `~/` for the home. */
const scanned = (path: string, home: string): string =>
  path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
const expanded = (path: string, home: string): string =>
  path === "~" || path.startsWith("~/") ? `${home}${path.slice(1)}` : path;

/** The found items under what was typed: every one while nothing is typed, else a folder or file prefix. */
export function foundFor(
  found: readonly ExternalSource[] | undefined,
  typed: string,
  home = homedir(),
): readonly ExternalItem[] {
  const prefix = scanned(typed.trim(), home);
  return (found ?? [])
    .flatMap((source) => source.items)
    .filter((item) => item.path.startsWith(prefix));
}

/** The starters a person may pick: `none` first, then the runtime's names as the setting lists them. */
export const startersOf = (list: readonly string[]): readonly (Starter | "none")[] => [
  "none",
  ...list.filter((id): id is Starter => ["General", "Review", "Planning"].includes(id)),
];

interface Deps {
  readonly admin: ProfileAdmin;
  readonly text: () => Readonly<Record<string, string>>;
  readonly starters: () => readonly (Starter | "none")[];
  readonly get: () => Flow;
  readonly set: (change: Partial<Flow>, notice?: string | null) => void;
}

/** The profile steps' operations; every refusal comes back as the notice, in the runtime's words. */
export function profileFlow({ admin, text, starters, get, set }: Deps) {
  const t = (key: string): string => text()[key] ?? "";
  const refused = (reason: string): void => set({}, reason);
  return {
    move(delta: number) {
      const last = starters().length - 1;
      set({ choice: Math.max(0, Math.min(last, get().choice + delta)) });
    },
    /**
     * Make the chosen starter's profile once; a blank choice makes none. `ok` false: the runtime
     * refused and the notice says why. `notice` is what to say once the flow moves on.
     */
    async start(): Promise<{ readonly ok: boolean; readonly notice?: string }> {
      const starter = starters()[get().choice];
      if (starter === undefined || starter === "none" || get().created !== undefined)
        return { ok: true };
      const name = fill(t("starterName"), { starter });
      const made = await admin.grants.start(name, starter);
      if (!made.ok) return (refused(made.reason), { ok: false });
      set({
        created: { profileId: made.profileId, offer: made.offer },
        confirmed: false,
        grants: undefined,
      });
      return { ok: true, notice: fill(t("starterCreated"), { name }) };
    },
    /** Read the grants in effect for the profile in use. */
    async readGrants() {
      const profileId = get().created?.profileId ?? admin.grants.profile();
      if (profileId === undefined) return;
      const listing = await admin.grants.list(profileId);
      if (listing.ok)
        set({
          grants: listing.view.grants.filter((grant) => grant.status === "active"),
        });
      else refused(listing.reason);
    },
    async confirmStarter() {
      const { created } = get();
      if (created === undefined) return;
      const listing = await admin.grants.confirm(created.offer);
      if (!listing.ok) return refused(listing.reason);
      set(
        {
          confirmed: true,
          grants: listing.view.grants.filter((grant) => grant.status === "active"),
        },
        t("grantsConfirmed"),
      );
    },
    setPath: (path: string) => set({ path, cursor: -1 }),
    /** Read what other tools left here, once; a failed read just leaves the list empty. */
    async scan() {
      if (get().found !== undefined) return;
      const read = await admin.transfer.scanSources();
      set({ found: read.ok ? read.value : [] });
    },
    /** The found item `by` rows away is highlighted; moving above the first goes back to the field. */
    moveCursor(by: number) {
      const shown = foundFor(get().found, get().path).length;
      set({ cursor: Math.max(-1, Math.min(shown - 1, get().cursor + by)) });
    },
    /** The found item at `at` (or the highlighted one) is picked or put back; a blocked one only takes the cursor. */
    togglePick(at = get().cursor) {
      const item = foundFor(get().found, get().path)[at];
      if (item === undefined) return;
      if (item.blocked !== undefined) return (refused(item.blocked), set({ cursor: at }));
      const { picked } = get();
      set({
        cursor: at,
        picked: picked.includes(item.id)
          ? picked.filter((id) => id !== item.id)
          : [...picked, item.id],
      });
    },
    toggleDetails: () => set({ details: !get().details }),
    /** Preview the picked files together, else the typed file or skills folder; a typed folder asks for a pick. */
    async preview() {
      const { found, picked, path } = get();
      const items = (found ?? [])
        .flatMap((source) => source.items)
        .filter((i) => picked.includes(i.id));
      if (items.length > 0) {
        const read = await admin.transfer.previewItems(items);
        if (read.ok) set({ preview: read.value }, null);
        else refused(read.reason);
        return;
      }
      const typed = path.trim();
      if (typed === "") return;
      const under = foundFor(found, typed);
      if (under.length > 0 && !under.some((item) => item.path === scanned(typed, homedir())))
        return refused(t("importPickFirst"));
      const read = await admin.transfer.previewImport(expanded(typed, homedir()));
      if (read.ok) set({ preview: read.value }, null);
      else refused(read.reason);
    },
    async confirmImport() {
      const { preview } = get();
      if (preview === undefined) return;
      const made = await admin.transfer.confirmImport(preview, t("importName"));
      if (!made.ok) return refused(made.reason);
      set(
        {
          preview: undefined,
          path: "",
          picked: [],
          cursor: -1,
          created: undefined,
          grants: undefined,
        },
        fill(t("importDone"), { name: made.value.profile.name }),
      );
    },
    cancelImport: () => set({ preview: undefined }, t("importCancelled")),
  };
}
