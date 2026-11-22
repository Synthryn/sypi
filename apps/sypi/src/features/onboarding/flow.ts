import type { GrantRecord, Starter, StarterOffer } from "../../runtime/grants.ts";
import type { ProfileAdmin } from "../../runtime/profile-admin.ts";
import type { ImportView } from "../../runtime/profile-transfer.ts";
import { fill } from "../session-commands/model.ts";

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
}

export const START_FLOW: Flow = {
  choice: 0,
  created: undefined,
  grants: undefined,
  confirmed: false,
  path: "",
  preview: undefined,
};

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
        set({ grants: listing.view.grants.filter((grant) => grant.status === "active") });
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
    setPath: (path: string) => set({ path }),
    async preview() {
      const path = get().path.trim();
      if (path === "") return;
      const read = await admin.transfer.previewImport(path);
      if (read.ok) set({ preview: read.value }, null);
      else refused(read.reason);
    },
    async confirmImport() {
      const { preview } = get();
      if (preview === undefined) return;
      const made = await admin.transfer.confirmImport(preview, t("importName"));
      if (!made.ok) return refused(made.reason);
      set(
        { preview: undefined, path: "", created: undefined, grants: undefined },
        fill(t("importDone"), { name: made.value.profile.name }),
      );
    },
    cancelImport: () => set({ preview: undefined }, t("importCancelled")),
  };
}
