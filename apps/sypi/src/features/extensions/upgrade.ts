import type { ActionRegistry } from "../../actions/registry.ts";
import { extensionsUpgradeDone } from "../../config/domains/extensions.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { Settings } from "../../config/settings.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";
import { showToast } from "../toasts/hub.ts";
import type { Extensions } from "./model.ts";

export const UPGRADE_REVIEW = "extensions.upgrade.review";
export const UPGRADE_DISMISS = "extensions.upgrade.dismiss";

/** Packages that used to be part of the client (`/stats`, lazygit, Neovim, split view). */
const MOVED = ["usage-insights", "panes"] as const;
/** An installed `stats` package, merged into `usage-insights` since, still provides `/stats`. */
const EARLIER: Partial<Record<string, string>> = { "usage-insights": "stats" };

/**
 * Offers the packages that moved out of the client once, to someone who set SyPi up before they
 * did: a notice with a review button per missing package (the normal review sheet; nothing
 * installs without it) and Dismiss. Any answer is remembered in `extensions.upgradeNoticeDone`.
 * A first run has nothing to migrate, so it only records that. Returns what stops the watch.
 */
export function offerMovedPackages(deps: {
  readonly settings: Settings;
  readonly extensions: Extensions;
  readonly config: Store<SypiConfig>;
  readonly app: AppStore;
  readonly actions: ActionRegistry;
  /** Whether this setup ever held a conversation: stats and panes only matter to someone who used them. */
  readonly hadHistory: () => Promise<boolean>;
}): () => void {
  const { settings, extensions, config, app, actions, hadHistory } = deps;
  // Asked now, before this run can write a turn: a chat while the packages still load is not an
  // earlier conversation. Undefined when the notice was already answered (reading the whole
  // catalogue would be wasted) or history is unreadable (the runtime is gone: ask next start).
  const earlier: Promise<boolean | undefined> = config.get().extensions.upgradeNoticeDone
    ? Promise.resolve(undefined)
    : hadHistory().catch(() => undefined);
  const remember = (): void => {
    if (config.get().extensions.upgradeNoticeDone) return;
    if (!settings.set(extensionsUpgradeDone, true, "global").ok)
      settings.set(extensionsUpgradeDone, true, "live");
  };
  const undo = [
    actions.provide({
      id: UPGRADE_REVIEW,
      title: "Review a moved package",
      palette: false,
      run: async (id) => {
        remember();
        if (id === undefined || id === "") return undefined;
        await extensions.open();
        await extensions.reviewTarget({ kind: "catalog", id });
        return undefined;
      },
    }),
    actions.provide({
      id: UPGRADE_DISMISS,
      title: "Dismiss the moved packages notice",
      palette: false,
      run: remember,
    }),
  ];
  const check = (): boolean => {
    const { status, installed, offers } = extensions.state.get();
    if (status !== "ready") return false;
    const { onboarding, extensionOps } = config.get();
    const has = (id: string): boolean =>
      installed.some((item) => item.id === id || item.id === EARLIER[id]);
    const missing = MOVED.filter((id) => !has(id) && offers.some((offer) => offer.id === id));
    // Never finished the first-run flow: this setup began after the move, or has nothing to keep.
    if (!onboarding.done || MOVED.every(has)) remember();
    else if (missing.length > 0)
      void earlier.then((used) => {
        if (used === undefined || config.get().extensions.upgradeNoticeDone) return undefined;
        // A home with no conversations never used the old built-ins: nothing to offer.
        if (!used) return remember();
        showToast(app, {
          tone: "info",
          source: "system",
          durationMs: 0,
          text: fill(extensionOps.upgradeNotice, { names: missing.join(", ") }),
          buttons: [
            ...missing.map((id) => ({
              label: fill(extensionOps.upgradeReview, { id }),
              actionId: UPGRADE_REVIEW,
              argument: id,
            })),
            { label: extensionOps.upgradeDismiss, actionId: UPGRADE_DISMISS },
          ],
        });
        return undefined;
      });
    return true;
  };
  let watching = !check();
  const stop = extensions.state.subscribe(() => {
    if (watching && check()) watching = false;
  });
  return () => {
    stop();
    for (const step of undo.toReversed()) step();
  };
}
