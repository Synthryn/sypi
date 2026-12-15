import type { ExtensionOpsConfig } from "../../config/domains/extension-ops.ts";
import type { ExtensionsConfig } from "../../config/domains/extensions.ts";
import type {
  ExtensionDetails,
  ExtensionOffer,
  ExtensionReview,
  ExtensionResources,
  ExtensionsSource,
  ExtensionTarget,
  InstalledExtension,
} from "../../runtime/extensions.ts";
import { createStore, type Store } from "../../state/create-store.ts";

export interface ExtensionsState {
  /** The palette sheet is open; the settings section shows the manager regardless. */
  readonly open: boolean;
  readonly status: "idle" | "loading" | "ready" | "failed";
  readonly installed: readonly InstalledExtension[];
  readonly offers: readonly ExtensionOffer[];
  readonly error: string | undefined;
  /** The local folder typed into the field. */
  readonly path: string;
  /** What the person is being asked to approve; nothing installs without one. */
  readonly review: ExtensionReview | undefined;
  /** A review is being read: a second press waits for it instead of starting another. */
  readonly reviewing: boolean;
  /** The extension whose removal waits for a yes. */
  readonly confirming: string | undefined;
  /** The extension whose removal together with its data waits for an explicit yes. */
  readonly purging: string | undefined;
  /** The extension the runtime is changing (on, off, restart, permission, removal); a second press does nothing. */
  readonly switching: string | undefined;
  /** The extension whose removal the runtime is carrying out; its remove button says so. */
  readonly removing: string | undefined;
  /** What the last removal did, for the person to read. */
  readonly notice: string | undefined;
  /** What each running extension uses, by id; undefined until the first reading, which happens only while the manager is on screen. */
  readonly resources: Readonly<Record<string, ExtensionResources>> | undefined;
}

const START: ExtensionsState = {
  open: false,
  status: "idle",
  installed: [],
  offers: [],
  error: undefined,
  path: "",
  review: undefined,
  reviewing: false,
  confirming: undefined,
  purging: undefined,
  switching: undefined,
  removing: undefined,
  notice: undefined,
  resources: undefined,
};

export type PeekedPermissions =
  | { readonly ok: true; readonly permissions: ExtensionDetails["permissions"] }
  | { readonly ok: false; readonly reason: string };

export interface Extensions {
  readonly state: Store<ExtensionsState>;
  readonly refresh: () => Promise<void>;
  readonly open: () => Promise<void>;
  readonly close: () => void;
  readonly setPath: (path: string) => void;
  /** Read a package and show the review; nothing is installed yet. */
  readonly reviewTarget: (target: ExtensionTarget) => Promise<void>;
  readonly reviewUpdate: (id: string) => Promise<void>;
  readonly cancelReview: () => void;
  /** What a catalog package's own manifest asks for, read without installing; the reason when it cannot be read. */
  readonly peekPermissions: (id: string) => Promise<PeekedPermissions>;
  readonly install: (options?: { readonly enable?: boolean }) => Promise<void>;
  readonly setEnabled: (id: string, enabled: boolean) => Promise<void>;
  /** Starts a stopped extension again; its reason stays until it runs. */
  readonly restart: (id: string) => Promise<void>;
  /** Lets an extension with permission only in another folder work in every folder. */
  readonly givePermission: (id: string) => Promise<void>;
  /** Removes `id`, after a yes when `confirmRemove` is on. */
  readonly remove: (id: string) => Promise<void>;
  /** Removes `id` and deletes its stored data; always asks, whatever `confirmRemove` says. */
  readonly removeWithData: (id: string) => Promise<void>;
  readonly cancelRemove: () => void;
  /** Settle an update's old work: wait for it or cancel it. */
  readonly settleUpdate: (id: string, mode: "drain" | "cancel") => Promise<void>;
  /** Reads each running extension's memory and CPU now and again every `resourcePollMs`, until the returned stop is called. */
  readonly watchResources: () => () => void;
  /** Stops reading update progress. */
  readonly dispose: () => void;
}

/** The runtime's wording for a reply that a newer profile revision replaced. */
const SUPERSEDED = /superseded|explicit readback/iu;

const settling = (extension: InstalledExtension): boolean =>
  extension.update !== undefined && !["done", "refused"].includes(extension.update.state);

/** The extension manager's state over the source: every change goes to the source, then the list is read again. */
export function createExtensions(
  source: ExtensionsSource,
  config: () => ExtensionsConfig,
  /** The wording and the interval of the update and removal parts. */
  ops: () => ExtensionOpsConfig,
): Extensions {
  const state = createStore<ExtensionsState>(START);
  const patch = (next: Partial<ExtensionsState>): void => state.set((s) => ({ ...s, ...next }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  /** An install whose reply a newer profile revision replaced: the list read later says if it landed. */
  let unconfirmed: { id: string; version: string; path: string } | undefined;
  const refresh = async (): Promise<void> => {
    clearTimeout(timer);
    patch({ status: "loading" });
    const listing = await source.list();
    if (listing.ok) {
      patch({
        status: "ready",
        installed: listing.installed,
        offers: listing.offers,
        error: undefined,
      });
      if (
        unconfirmed !== undefined &&
        listing.installed.some((i) => i.id === unconfirmed?.id && i.version === unconfirmed.version)
      ) {
        if (state.get().path === unconfirmed.path) patch({ path: "" });
        unconfirmed = undefined;
      }
      // An update that is still settling is read again until it is done.
      if (!disposed && ops().pollMs > 0 && listing.installed.some(settling)) {
        timer = setTimeout(() => void refresh(), ops().pollMs);
      }
    } else patch({ status: "failed", error: listing.reason });
  };
  /**
   * Removes a package. A change made a moment before can still be replaying, which supersedes the
   * removal; the list read back says whether it took, and a package still there is asked for again once.
   */
  const removeSettled = async (
    id: string,
    options: { readonly purge: boolean } | undefined,
    after: () => Partial<ExtensionsState>,
  ): Promise<void> => {
    if (state.get().switching !== undefined) return;
    patch({ switching: id, removing: id });
    try {
      const superseded = await change(source.remove(id, options), after);
      if (superseded && state.get().installed.some((item) => item.id === id))
        await change(source.remove(id, options), after);
    } finally {
      patch({ switching: undefined, removing: undefined });
    }
  };
  const change = async (
    done: Promise<{ ok: boolean; reason?: string }>,
    /** What a success leaves behind; read once the reply is in, so it sees what was typed meanwhile. */
    after: () => Partial<ExtensionsState> = () => ({}),
  ): Promise<boolean> => {
    const result = await done;
    if (result.ok) {
      patch({
        confirming: undefined,
        purging: undefined,
        error: undefined,
        ...after(),
      });
      await refresh();
      return false;
    }
    if (result.reason !== undefined && SUPERSEDED.test(result.reason)) {
      // The profile moved on while the action ran: the list read again is the truth.
      patch({
        confirming: undefined,
        purging: undefined,
        error: undefined,
        notice: ops().profileRefreshed,
        review: undefined,
      });
      await refresh();
      return true;
    }
    // A refused change can still have changed the package (a removal that stopped part way):
    // read the list first, since a read clears the error, then say what was refused.
    await refresh();
    patch({ error: result.reason ?? "the runtime refused" });
    return false;
  };
  const reviewTarget = async (target: ExtensionTarget): Promise<void> => {
    if (state.get().reviewing) return;
    patch({ reviewing: true, error: undefined });
    try {
      const result = await source.review(target);
      if (result.ok)
        patch({
          review: result.review,
          error: undefined,
          confirming: undefined,
        });
      else patch({ error: result.reason });
    } finally {
      patch({ reviewing: false });
    }
  };
  return {
    state,
    refresh,
    async open() {
      patch({ open: true });
      await refresh();
    },
    close: () =>
      patch({
        open: false,
        review: undefined,
        confirming: undefined,
        purging: undefined,
        notice: undefined,
      }),
    setPath: (path) => patch({ path: path.replaceAll("\n", "") }),
    reviewTarget,
    async reviewUpdate(id) {
      const extension = state.get().installed.find((item) => item.id === id);
      if (extension?.source !== undefined) await reviewTarget(extension.source);
      else if (extension !== undefined) patch({ error: config().noSourceLabel });
    },
    cancelReview: () => patch({ review: undefined }),
    async peekPermissions(id) {
      try {
        const result = await source.review({ kind: "catalog", id });
        if (!result.ok) return { ok: false, reason: result.reason };
        return { ok: true, permissions: result.review.details.permissions };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    },
    async install(options) {
      const { review } = state.get();
      if (review === undefined) return;
      const { id, name, version } = review.details;
      const isFresh = review.installedVersion === undefined;
      const enable = options?.enable ?? true;
      const text = isFresh ? ops().installedNotice : ops().updatedNotice;
      const reviewed = state.get().path;
      // What was typed while the install ran is the next package's path, not this one's.
      const emptied = (): Partial<ExtensionsState> =>
        state.get().path === reviewed ? { path: "" } : {};
      unconfirmed = { id, version, path: reviewed };
      let replied = false;
      await change(source.install(review.token, isFresh ? { enable } : undefined), () => {
        replied = true;
        return {
          review: undefined,
          ...emptied(),
          notice: text.replace("{name}", name).replace("{version}", version),
        };
      });
      // A reply a newer profile revision replaced says nothing; the list read, now or later, does.
      // A package there at the reviewed version was installed, so its path is done with too.
      if (replied || state.get().error !== undefined) unconfirmed = undefined;
    },
    async setEnabled(id, enabled) {
      if (state.get().switching !== undefined) return;
      patch({ switching: id });
      try {
        // A change made a moment before can still be replaying and supersede this one; the list read
        // back says whether it took, and a package left as it was is asked for again once.
        const superseded = await change(source.setEnabled(id, enabled));
        const now = state.get().installed.find((item) => item.id === id);
        if (superseded && now !== undefined && now.enabled !== enabled)
          await change(source.setEnabled(id, enabled));
      } finally {
        patch({ switching: undefined });
      }
    },
    async restart(id) {
      if (state.get().switching !== undefined || source.restart === undefined) return;
      patch({ switching: id });
      try {
        await change(source.restart(id));
      } finally {
        patch({ switching: undefined });
      }
    },
    async givePermission(id) {
      if (state.get().switching !== undefined || source.givePermission === undefined) return;
      patch({ switching: id });
      try {
        await change(source.givePermission(id));
      } finally {
        patch({ switching: undefined });
      }
    },
    async remove(id) {
      if (config().confirmRemove && state.get().confirming !== id) {
        patch({ confirming: id, purging: undefined });
        return;
      }
      await removeSettled(id, undefined, () => ({ notice: ops().removedKept }));
    },
    async removeWithData(id) {
      if (state.get().purging !== id) {
        patch({ purging: id, confirming: undefined });
        return;
      }
      await removeSettled(id, { purge: true }, () => ({
        notice: ops().removedPurged,
      }));
    },
    cancelRemove: () => patch({ confirming: undefined, purging: undefined }),
    async settleUpdate(id, mode) {
      if (source.settleUpdate === undefined) return;
      await change(source.settleUpdate(id, mode));
    },
    watchResources() {
      const read = source.resources?.bind(source);
      if (read === undefined) return () => {};
      let stopped = false;
      let next: ReturnType<typeof setTimeout> | undefined;
      const sample = async (): Promise<void> => {
        const found = await read().catch(() => []);
        if (stopped) return;
        patch({
          resources: Object.fromEntries(found.map((item) => [item.id, item])),
        });
        if (config().resourcePollMs > 0)
          next = setTimeout(() => void sample(), config().resourcePollMs);
      };
      void sample();
      return () => {
        stopped = true;
        clearTimeout(next);
      };
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}
