import type { RuntimeControl } from "../../runtime/control.ts";
import type { Feature } from "../feature.ts";
import { bindPage } from "../page.ts";
import { createUsagePage, UsageView } from "./view.tsx";

export const USAGE_OPEN = "usage.open";

/**
 * `/usage`: a full-screen view of the session's tokens and cost and of the context window, each
 * number tagged by how the runtime knows it. Built per client: it reads the runtime control.
 */
export function usageFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "usage",
    install({ slots, actions }) {
      const page = createUsagePage();
      const unbind = bindPage(slots, "usage", page, () => <UsageView page={page} />);
      const undo = actions.provide({
        id: USAGE_OPEN,
        title: "Usage and context",
        slash: ["usage"],
        async run() {
          const { control } = deps;
          page.set({
            open: true,
            loading: true,
            usage: undefined,
            context: undefined,
            error: undefined,
          });
          try {
            const [totals, readback] = await Promise.all([
              control.usage === undefined ? null : control.usage(),
              control.context?.(),
            ]);
            page.set((s) => ({ ...s, loading: false, usage: totals, context: readback }));
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            page.set((s) => ({ ...s, loading: false, error: reason }));
          }
        },
      });
      return () => {
        undo();
        unbind();
      };
    },
  };
}
