import type {
  ExtensionBundle,
  ExtensionOffer,
  ExtensionDetails,
  ExtensionReview,
  ExtensionsSource,
} from "../../runtime/extensions.ts";
import { createStore, type Store } from "../../state/create-store.ts";

interface BundleFailure {
  readonly id: string;
  readonly reason: string;
}

/** One combined review: every package the chosen bundles would add, and those that could not be read. */
interface BundleReview {
  readonly reviews: readonly ExtensionReview[];
  readonly failures: readonly BundleFailure[];
}

/** What an install or removal did, package by package. */
export interface BundleOutcome {
  readonly kind: "install" | "remove";
  readonly done: readonly string[];
  readonly failed: readonly BundleFailure[];
  readonly total: number;
}

export interface BundlesState {
  readonly status: "idle" | "loading" | "ready" | "failed";
  readonly error: string | undefined;
  readonly bundles: readonly ExtensionBundle[];
  /** Catalog offers available for custom individual plugin selection. */
  readonly offers: readonly ExtensionOffer[];
  /** Ids of the packages installed now. */
  readonly installed: readonly string[];
  /** Capabilities known from installed packages or prior reviews, keyed by plugin id. */
  readonly knownCapabilities: Readonly<Record<string, readonly string[]>>;
  /** Why a package's manifest could not be read, by plugin id; its permissions stay unknown. */
  readonly unreadable: Readonly<Record<string, string>>;
  /** Bundle ids picked for installing. */
  readonly chosen: readonly string[];
  /** Individual catalog plugin ids picked outside a preset bundle. */
  readonly custom: readonly string[];
  /** The bundle the keyboard is on. */
  readonly cursor: number;
  /** Reading the review or installing: a second press does nothing. */
  readonly busy: boolean;
  readonly review: BundleReview | undefined;
  readonly outcome: BundleOutcome | undefined;
  /** The bundle whose removal waits for a yes. */
  readonly confirming: string | undefined;
  /** The card Back from the review hands the focus to, so it is not left to whatever is drawn first. */
  readonly back: string | undefined;
}

export interface Bundles {
  readonly state: Store<BundlesState>;
  /** `firstRun` picks {@link PRESELECTED}, once until a reopening `clear`, so unpicking it sticks. */
  readonly load: (firstRun?: boolean) => Promise<void>;
  /** Read the manifests of catalog packages whose permissions are not known yet, for the preview. */
  readonly learn: (ids: readonly string[]) => Promise<void>;
  readonly toggle: (id: string) => void;
  readonly toggleCustom: (pluginId: string) => void;
  readonly clearCustom: () => void;
  readonly move: (delta: number) => void;
  readonly toggleCursor: () => void;
  /** Read every package the chosen bundles would add and show them together; installs nothing. */
  readonly reviewChosen: () => Promise<void>;
  readonly cancelReview: () => void;
  /** Install exactly the reviewed packages, one after the other; a refusal does not stop the rest. */
  readonly installReviewed: () => Promise<void>;
  /** Remove a bundle's packages, after a yes when removal asks; packages another whole bundle needs stay. */
  readonly remove: (id: string) => Promise<void>;
  readonly cancelRemove: () => void;
  /** Drop the picks; `reopened` also lets the first run's preselection happen again. */
  readonly clear: (reopened?: boolean) => void;
}

const START: BundlesState = {
  status: "idle",
  error: undefined,
  bundles: [],
  offers: [],
  installed: [],
  knownCapabilities: {},
  unreadable: {},
  chosen: [],
  custom: [],
  cursor: 0,
  busy: false,
  review: undefined,
  outcome: undefined,
  confirming: undefined,
  back: undefined,
};

/** What a review shows the person: the archive, anything downloaded, the version replaced and the package. */
function disclosure(review: ExtensionReview): string {
  const { fetch, installedVersion, details } = review;
  return JSON.stringify([fetch?.sha256, fetch?.downloads, installedVersion, details]);
}

/** How much of a bundle is installed: all, some (`done` of `total`) or none. */
export function bundleCoverage(
  bundle: ExtensionBundle,
  installed: readonly string[],
): { readonly done: number; readonly total: number } {
  return {
    done: bundle.plugins.filter((id) => installed.includes(id)).length,
    total: bundle.plugins.length,
  };
}

/** The packages the bundles `ids` (plus any custom picks) would add: not installed, each once. */
export function missingPlugins(
  state: Pick<BundlesState, "bundles" | "installed"> & { readonly custom?: readonly string[] },
  ids: readonly string[],
): readonly string[] {
  const wanted = [
    ...state.bundles.filter(({ id }) => ids.includes(id)).flatMap(({ plugins }) => plugins),
    ...(state.custom ?? []),
  ];
  return [...new Set(wanted)].filter((id) => !state.installed.includes(id));
}

/** The bundle a first run starts with picked; the review before installing still comes. */
export const PRESELECTED = "essentials";
/** The bundle ids the first-run step offers, in order; the rest stay in the plugin manager. */
const FIRST_RUN = [PRESELECTED, "minimal", "developer", "agent", "writer", "reviewer"];

/** The first-run cards: None, the starter bundles, Everything (the whole catalog; each plugin is still reviewed), then Create your own. */
export function firstRunBundles(
  bundles: readonly ExtensionBundle[],
  offers: readonly ExtensionOffer[],
): readonly ExtensionBundle[] {
  const none: ExtensionBundle = {
    id: "none",
    title: "None",
    icon: "default",
    description: "Start bare and add plugins yourself",
    plugins: [],
  };
  // Picked one by one in the picker under the cards, which add to whatever is chosen.
  const own: ExtensionBundle = {
    id: "own",
    title: "Create your own",
    icon: "default",
    description: "Pick plugins one by one",
    plugins: [],
  };
  const starters = FIRST_RUN.flatMap((id) => bundles.filter((bundle) => bundle.id === id));
  if (offers.length === 0) return [none, ...starters, own];
  return [
    none,
    ...starters,
    {
      id: "everything",
      title: "Everything",
      icon: "team",
      description: "Every first-party plugin",
      plugins: offers.map(({ id }) => id),
    },
    own,
  ];
}

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const capabilitiesOf = (permissions: ExtensionDetails["permissions"]): readonly string[] =>
  permissions.mode === "required" ? permissions.capabilities : [];

/**
 * Bundle install and removal over the same source and consent review as single packages: the
 * review lists every package of every chosen bundle, and only what it showed is installed.
 */
export function createBundles(
  source: ExtensionsSource,
  options: {
    readonly confirmRemove: () => boolean;
    /** Called after the installed set changed, so other views read it again. */
    readonly changed?: () => Promise<void> | void;
    /** Picks and orders the cards from the catalog's bundles and offers; all of them when absent. */
    readonly offered?: (
      bundles: readonly ExtensionBundle[],
      offers: readonly ExtensionOffer[],
    ) => readonly ExtensionBundle[];
  },
): Bundles {
  const state = createStore<BundlesState>(START);
  const patch = (next: Partial<BundlesState>): void => state.set((s) => ({ ...s, ...next }));
  const fetchCards = async (): Promise<void> => {
    patch({ status: "loading" });
    // A source that throws must not leave the cards loading for good.
    const listing = await source.list().catch((error: unknown) => ({
      ok: false as const,
      reason: reasonOf(error),
    }));
    if (!listing.ok) return patch({ status: "failed", error: listing.reason });
    const installedCaps: Record<string, readonly string[]> = { ...state.get().knownCapabilities };
    for (const item of listing.installed) {
      installedCaps[item.id] = capabilitiesOf(item.permissions);
    }
    patch({
      status: "ready",
      error: undefined,
      bundles: options.offered?.(listing.bundles ?? [], listing.offers) ?? listing.bundles ?? [],
      offers: listing.offers,
      installed: listing.installed.map(({ id }) => id),
      knownCapabilities: installedCaps,
    });
  };
  const settled = async (outcome: BundleOutcome, next: Partial<BundlesState>): Promise<void> => {
    patch({ ...next, outcome, busy: false });
    await options.changed?.();
    await fetchCards();
  };
  let preselected = false;
  const load = async (firstRun = false): Promise<void> => {
    await fetchCards();
    const now = state.get();
    if (!firstRun || preselected || now.status !== "ready") return;
    preselected = true;
    if (now.chosen.length === 0 && missingPlugins(now, [PRESELECTED]).length > 0)
      patch({ chosen: [PRESELECTED] });
  };
  // "None" stands alone: picking it drops the other picks, and picking another drops it.
  const toggle = (id: string): void => {
    const { chosen, custom } = state.get();
    const off = chosen.includes(id);
    patch({
      chosen: off
        ? chosen.filter((item) => item !== id)
        : id === "none"
          ? [id]
          : [...chosen.filter((item) => item !== "none"), id],
      custom: id === "none" && !off ? [] : custom,
      outcome: undefined,
    });
  };
  const toggleCustom = (pluginId: string): void =>
    patch({
      custom: state.get().custom.includes(pluginId)
        ? state.get().custom.filter((item) => item !== pluginId)
        : [...state.get().custom, pluginId],
      outcome: undefined,
    });
  const reading = new Set<string>();
  const learn = async (ids: readonly string[]): Promise<void> => {
    const { knownCapabilities, unreadable } = state.get();
    const todo = ids.filter(
      (id) =>
        knownCapabilities[id] === undefined && unreadable[id] === undefined && !reading.has(id),
    );
    for (const id of todo) reading.add(id);
    for (const id of todo) {
      try {
        const result = await source.review({ kind: "catalog", id });
        if (result.ok) {
          patch({
            knownCapabilities: {
              ...state.get().knownCapabilities,
              [id]: capabilitiesOf(result.review.details.permissions),
            },
          });
        } else patch({ unreadable: { ...state.get().unreadable, [id]: result.reason } });
      } catch (error) {
        patch({ unreadable: { ...state.get().unreadable, [id]: reasonOf(error) } });
      }
      reading.delete(id);
    }
  };
  return {
    state,
    load,
    learn,
    toggle,
    toggleCustom,
    clearCustom: () => patch({ custom: [], outcome: undefined }),
    move(delta) {
      const { bundles, cursor } = state.get();
      patch({ cursor: Math.max(0, Math.min(bundles.length - 1, cursor + delta)) });
    },
    toggleCursor() {
      const bundle = state.get().bundles[state.get().cursor];
      if (bundle !== undefined) toggle(bundle.id);
    },
    async reviewChosen() {
      if (state.get().busy) return;
      const ids = missingPlugins(state.get(), state.get().chosen);
      patch({ outcome: undefined });
      if (ids.length === 0) return;
      patch({ busy: true });
      const reviews: ExtensionReview[] = [];
      const failures: BundleFailure[] = [];
      for (const id of ids) {
        try {
          const result = await source.review({ kind: "catalog", id });
          if (result.ok) reviews.push(result.review);
          else failures.push({ id, reason: result.reason });
        } catch (error) {
          failures.push({ id, reason: reasonOf(error) });
        }
      }
      const nextCaps: Record<string, readonly string[]> = { ...state.get().knownCapabilities };
      for (const item of reviews) {
        nextCaps[item.details.id] = capabilitiesOf(item.details.permissions);
      }
      patch({ busy: false, knownCapabilities: nextCaps, review: { reviews, failures } });
    },
    cancelReview: () => patch({ review: undefined, back: state.get().chosen.at(-1) }),
    async installReviewed() {
      const { review, busy } = state.get();
      if (review === undefined || busy) return;
      patch({ busy: true });
      const done: string[] = [];
      const failed: BundleFailure[] = [...review.failures];
      // Each install changes the installed set, which voids every review still open, so each
      // package is read again just before its install and goes in only if it discloses what was shown.
      for (const shown of review.reviews) {
        const { id } = shown.details;
        try {
          const fresh = await source.review(shown.target);
          if (!fresh.ok) failed.push({ id, reason: fresh.reason });
          else if (disclosure(fresh.review) !== disclosure(shown))
            failed.push({ id, reason: "changed since you reviewed it; review it again" });
          else {
            const result = await source.install(fresh.review.token);
            if (result.ok) done.push(id);
            else failed.push({ id, reason: result.reason ?? "the runtime refused" });
          }
        } catch (error) {
          failed.push({ id, reason: reasonOf(error) });
        }
      }
      await settled(
        { kind: "install", done, failed, total: review.reviews.length + review.failures.length },
        { review: undefined, chosen: [], custom: [] },
      );
    },
    async remove(id) {
      const { bundles, installed, busy, confirming } = state.get();
      const bundle = bundles.find((item) => item.id === id);
      if (bundle === undefined || busy) return;
      if (options.confirmRemove() && confirming !== id) return patch({ confirming: id });
      // A package a fully installed other bundle lists stays: that bundle would be left broken.
      const kept = new Set(
        bundles
          .filter(
            (other) =>
              other.id !== id && bundleCoverage(other, installed).done === other.plugins.length,
          )
          .flatMap(({ plugins }) => plugins),
      );
      const targets = bundle.plugins.filter(
        (plugin) => installed.includes(plugin) && !kept.has(plugin),
      );
      patch({ busy: true, confirming: undefined });
      const done: string[] = [];
      const failed: BundleFailure[] = [];
      for (const plugin of targets) {
        try {
          const result = await source.remove(plugin);
          if (result.ok) done.push(plugin);
          else failed.push({ id: plugin, reason: result.reason ?? "the runtime refused" });
        } catch (error) {
          failed.push({ id: plugin, reason: reasonOf(error) });
        }
      }
      await settled({ kind: "remove", done, failed, total: targets.length }, {});
    },
    cancelRemove: () => patch({ confirming: undefined }),
    clear(reopened = false) {
      if (reopened) preselected = false;
      patch({
        chosen: [],
        custom: [],
        review: undefined,
        outcome: undefined,
        confirming: undefined,
      });
    },
  };
}
