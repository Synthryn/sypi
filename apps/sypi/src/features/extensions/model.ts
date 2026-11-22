import type { ExtensionsConfig } from "../../config/domains/extensions.ts";
import type {
  ExtensionOffer,
  ExtensionReview,
  ExtensionsSource,
  ExtensionTarget,
  InstalledExtension,
} from "../../runtime/extensions.ts";
import { createStore, type Store } from "../../state/store.ts";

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
  /** The extension whose removal waits for a yes. */
  readonly confirming: string | undefined;
}

const START: ExtensionsState = {
  open: false,
  status: "idle",
  installed: [],
  offers: [],
  error: undefined,
  path: "",
  review: undefined,
  confirming: undefined,
};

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
  readonly install: () => Promise<void>;
  readonly setEnabled: (id: string, enabled: boolean) => Promise<void>;
  /** Removes `id`, after a yes when `confirmRemove` is on. */
  readonly remove: (id: string) => Promise<void>;
  readonly cancelRemove: () => void;
}

/** The extension manager's state over the source: every change goes to the source, then the list is read again. */
export function createExtensions(
  source: ExtensionsSource,
  config: () => ExtensionsConfig,
): Extensions {
  const state = createStore<ExtensionsState>(START);
  const patch = (next: Partial<ExtensionsState>): void => state.set((s) => ({ ...s, ...next }));
  const refresh = async (): Promise<void> => {
    patch({ status: "loading" });
    const listing = await source.list();
    if (listing.ok) {
      patch({
        status: "ready",
        installed: listing.installed,
        offers: listing.offers,
        error: undefined,
      });
    } else patch({ status: "failed", error: listing.reason });
  };
  const change = async (
    done: Promise<{ ok: boolean; reason?: string }>,
    after: Partial<ExtensionsState> = {},
  ): Promise<void> => {
    const result = await done;
    if (result.ok) {
      patch({ confirming: undefined, error: undefined, ...after });
      await refresh();
    } else patch({ error: result.reason ?? "the runtime refused" });
  };
  const reviewTarget = async (target: ExtensionTarget): Promise<void> => {
    const result = await source.review(target);
    if (result.ok) patch({ review: result.review, error: undefined, confirming: undefined });
    else patch({ error: result.reason });
  };
  return {
    state,
    refresh,
    async open() {
      patch({ open: true });
      await refresh();
    },
    close: () => patch({ open: false, review: undefined, confirming: undefined }),
    setPath: (path) => patch({ path: path.replaceAll("\n", "") }),
    reviewTarget,
    async reviewUpdate(id) {
      const extension = state.get().installed.find((item) => item.id === id);
      if (extension?.source !== undefined) await reviewTarget(extension.source);
      else if (extension !== undefined) patch({ error: config().noSourceLabel });
    },
    cancelReview: () => patch({ review: undefined }),
    async install() {
      const { review } = state.get();
      if (review !== undefined)
        await change(source.install(review.token), { review: undefined, path: "" });
    },
    setEnabled: (id, enabled) => change(source.setEnabled(id, enabled)),
    async remove(id) {
      if (config().confirmRemove && state.get().confirming !== id) {
        patch({ confirming: id });
        return;
      }
      await change(source.remove(id));
    },
    cancelRemove: () => patch({ confirming: undefined }),
  };
}
