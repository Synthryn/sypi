import type { GrantRecord, Starter, StarterOffer } from "../../runtime/grants.ts";
import type { ProfileAdmin } from "../../runtime/profile-admin.ts";
import type { ExternalSource, ImportView } from "../../runtime/profile-transfer.ts";
import { fill } from "../../text/template.ts";
import { importRows, itemsUnder, openAtFirst, pickAll, type ImportRow } from "./import-tree.ts";

/** What the starter, import and grants steps hold between steps. */
export interface Flow {
  /** Index into the starters on offer; 0 is the blank choice. */
  readonly choice: number;
  /** The profile a starter made, with the offer that lists what it would be granted. */
  readonly created: { readonly profileId: string; readonly offer: StarterOffer } | undefined;
  /** The grants in effect for the profile in use; `undefined` until read. */
  readonly grants: readonly GrantRecord[] | undefined;
  readonly confirmed: boolean;
  readonly preview: ImportView | undefined;
  /** What other tools left on this machine; `undefined` until the import step read it. */
  readonly found: readonly ExternalSource[] | undefined;
  /** Ids of the found items picked for the preview. */
  readonly picked: readonly string[];
  /** The highlighted row of the import tree. */
  readonly cursor: number;
  /** Keys of the open folders of the import tree. */
  readonly open: readonly string[];
  /** Extra pages shown of each long folder ("load more"). */
  readonly more: Readonly<Record<string, number>>;
  /** The permissions step lists the exact rules, not just the plain sentences. */
  readonly details: boolean;
  /** The highlighted row of the permissions step: a preset, "Customize", then the tools under it. */
  readonly permCursor: number;
  /** The permissions step shows the tool switches under "Customize". */
  readonly customize: boolean;
}

export const START_FLOW: Flow = {
  choice: 0,
  created: undefined,
  grants: undefined,
  confirmed: false,
  preview: undefined,
  found: undefined,
  picked: [],
  cursor: 0,
  open: [],
  more: {},
  details: false,
  permCursor: 0,
  customize: false,
};

/** The import tree's rows as the flow shows them, `page` children of a folder at a time. */
export const rowsOf = (flow: Flow, page: number): readonly ImportRow[] =>
  importRows(flow.found ?? [], flow, page);

/** The starters a person may pick: `none` first, then the runtime's names as the setting lists them. */
export const startersOf = (list: readonly string[]): readonly (Starter | "none")[] => [
  "none",
  ...list.filter((id): id is Starter => ["General", "Review", "Planning"].includes(id)),
];

interface Deps {
  readonly admin: ProfileAdmin;
  readonly text: () => Readonly<Record<string, string>>;
  readonly starters: () => readonly (Starter | "none")[];
  /** Children of a folder shown before its "load more" row. */
  readonly page: () => number;
  readonly get: () => Flow;
  readonly set: (change: Partial<Flow>, notice?: string | null) => void;
}

/** The profile steps' operations; every refusal comes back as the notice, in the runtime's words. */
export function profileFlow({ admin, text, starters, page, get, set }: Deps) {
  const t = (key: string): string => text()[key] ?? "";
  const refused = (reason: string): void => set({}, reason);
  const rows = (): readonly ImportRow[] => rowsOf(get(), page());
  const openFolder = (key: string, open: boolean): void => {
    const others = get().open.filter((k) => k !== key);
    set({ open: open ? [...others, key] : others });
  };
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
      if (starter === undefined || starter === "none") return { ok: true };
      return this.useStarter(starter);
    },
    /**
     * Make `starter`'s profile unless it is the one already made. A different starter chosen before
     * the first was allowed replaces it: the unallowed profile is deleted, so the permissions step
     * always offers what was chosen last. An allowed one stays; nothing replaces it.
     */
    async useStarter(
      starter: Starter,
    ): Promise<{ readonly ok: boolean; readonly notice?: string }> {
      const { created, confirmed } = get();
      if (created !== undefined && (confirmed || created.offer.starter === starter))
        return { ok: true };
      const name = fill(t("starterName"), { starter });
      const made = await admin.grants.start(name, starter);
      if (!made.ok) return (refused(made.reason), { ok: false });
      set({
        created: { profileId: made.profileId, offer: made.offer },
        confirmed: false,
        grants: undefined,
      });
      if (created !== undefined) {
        const gone = await admin.grants.discard(created.profileId);
        if (!gone.ok) refused(gone.reason);
      }
      return { ok: true, notice: fill(t("starterCreated"), { name }) };
    },
    /** The permissions step's highlight moves `by` rows among `rows`, stopping at either end. */
    movePerm(by: number, count: number) {
      set({ permCursor: Math.max(0, Math.min(count - 1, get().permCursor + by)) });
    },
    /** Show or hide the tool switches; hiding them puts the highlight back on "Customize". */
    toggleCustomize(at: number) {
      set({ customize: !get().customize, permCursor: at });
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
        fill(t("grantsConfirmed"), { starter: created.offer.starter }),
      );
    },
    /** Read what other tools left here, once; a failed read just leaves the list empty. */
    async scan() {
      if (get().found !== undefined) return;
      const read = await admin.transfer.scanSources();
      const found = read.ok ? read.value : [];
      set({ found, open: openAtFirst(found), cursor: 0 });
    },
    /** The row `by` rows away is highlighted, stopping at either end. */
    moveCursor(by: number) {
      set({ cursor: Math.max(0, Math.min(rows().length - 1, get().cursor + by)) });
    },
    /**
     * Space on a row (or a click): an item is picked or put back, a folder or the "everything" row
     * picks all it holds, "load more" shows the next page. A blocked item says why.
     */
    togglePick(at = get().cursor) {
      const row = rows()[at];
      if (row === undefined) return;
      set({ cursor: at });
      if (row.kind === "more") return this.loadMore(at);
      if (row.kind === "item" && row.item.blocked !== undefined) return refused(row.item.blocked);
      const items =
        row.kind === "all"
          ? row.items
          : row.kind === "folder"
            ? itemsUnder(row.folder)
            : [row.item];
      set({ picked: pickAll(get().found ?? [], get().picked, items) });
    },
    /** Enter or a click on a folder opens or closes it; on "load more" shows the next page. */
    activate(at = get().cursor): boolean {
      const row = rows()[at];
      if (row?.kind === "more") return (this.loadMore(at), true);
      if (row?.kind !== "folder") return false;
      set({ cursor: at });
      openFolder(row.folder.key, !row.open);
      return true;
    },
    loadMore(at: number) {
      const row = rows()[at];
      if (row?.kind !== "more") return;
      const { more } = get();
      set({ more: { ...more, [row.folder.key]: (more[row.folder.key] ?? 0) + 1 } });
    },
    /**
     * Right opens a closed folder, then steps into it; Left closes an open folder, else goes to the
     * folder holding the row. `false`: there was nothing to do (the step may use the key).
     */
    side(direction: 1 | -1): boolean {
      const all = rows();
      const at = get().cursor;
      const row = all[at];
      if (row === undefined || row.kind === "all") return false;
      if (row.kind === "folder" && row.open === (direction === -1))
        return (openFolder(row.folder.key, direction === 1), true);
      if (direction === 1) return row.kind === "folder" && (this.moveCursor(1), true);
      const parent = all.findLastIndex(
        (other, i) => i < at && other.kind === "folder" && other.depth === row.depth - 1,
      );
      if (parent < 0) return false;
      set({ cursor: parent });
      return true;
    },
    toggleDetails: () => set({ details: !get().details }),
    /** Preview the picked items together; nothing is created yet. */
    async preview() {
      const { found, picked } = get();
      const items = (found ?? [])
        .flatMap((source) => source.items)
        .filter((i) => picked.includes(i.id));
      if (items.length === 0) return refused(t("importPickFirst"));
      const read = await admin.transfer.previewItems(items);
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
          picked: [],
          created: undefined,
          grants: undefined,
        },
        fill(t("importDone"), { name: made.value.profile.name }),
      );
    },
    cancelImport: () => set({ preview: undefined }, t("importCancelled")),
  };
}
