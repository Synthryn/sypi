import type { RuntimeControl } from "../../runtime/control.ts";
import type { Feature } from "../feature.ts";
import { bindPage } from "../page.ts";
import { createSavedRequests } from "./saved-model.ts";
import { SavedView } from "./saved-view.tsx";
import { createUsagePage, type UsageReadout, UsageView } from "./view.tsx";

async function readUsage({ usage }: RuntimeControl): Promise<UsageReadout> {
  if (usage === undefined) return { kind: "unsupported" };
  const totals = await usage();
  return totals === undefined ? { kind: "no-session" } : { kind: "measured", totals };
}

export const USAGE_OPEN = "usage.open";
export const RECEIPTS_OPEN = "usage.receipts.open";

/**
 * `/usage`: a full-screen view of the session's tokens and cost and of the context window, each
 * number tagged by how the runtime knows it. Built per client: it reads the runtime control.
 */
export function usageFeature(deps: {
  readonly control: RuntimeControl;
  /** Clock for the age of an allowance observation. */
  readonly now?: () => number;
}): Feature {
  return {
    id: "usage",
    install({ slots, actions, client, config }) {
      const now = deps.now ?? Date.now;
      const saved = createSavedRequests({
        control: () => deps.control.savedRequests,
        client,
        config,
      });
      const unbindSaved = bindPage(
        slots,
        "usage.receipts",
        saved.state,
        () => <SavedView page={saved} now={now} />,
        () => saved.state.set((s) => ({ ...s, open: false })),
      );
      const undoSaved = actions.provide({
        id: RECEIPTS_OPEN,
        title: "Saved requests and receipts",
        slash: ["receipts"],
        run() {
          saved.open();
        },
      });
      const page = createUsagePage();
      const unbind = bindPage(
        slots,
        "usage",
        page,
        () => <UsageView page={page} />,
        () => page.set((s) => ({ ...s, open: false })),
      );
      const undo = actions.provide({
        id: USAGE_OPEN,
        title: "Usage and context",
        slash: ["usage"],
        async run() {
          const { control } = deps;
          page.set({ open: true, load: { kind: "loading" } });
          try {
            const [totals, readback] = await Promise.all([readUsage(control), control.context?.()]);
            page.set((s) => ({
              ...s,
              load: {
                kind: "loaded",
                usage: totals,
                context: readback,
              },
            }));
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            page.set((s) => ({ ...s, load: { kind: "failed", reason } }));
          }
        },
      });
      return () => {
        undo();
        unbind();
        undoSaved();
        unbindSaved();
        saved.dispose();
      };
    },
  };
}
