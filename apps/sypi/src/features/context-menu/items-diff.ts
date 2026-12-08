import type { ActionRegistry } from "../../actions/registry.ts";
import { annotate, canAnnotate, type Target } from "../annotate/index.tsx";
import type { MenuEntry } from "./registry.ts";

/** A change of the review page as a menu target: the lines it shows, ready to be annotated. */
export interface DiffTarget {
  readonly note: Target;
}

/** The diff view's items: Annotate on a change; the review page's own buttons and key do the same. */
export function diffEntries(actions: ActionRegistry): readonly MenuEntry<DiffTarget>[] {
  return [
    {
      id: "diff.annotate",
      target: "diff",
      icon: "edit",
      group: "compose",
      label: (_, { config }) => (config.annotate.enabled ? config.annotate.label : ""),
      when: () => canAnnotate(actions),
      async run(target) {
        const result = await annotate(actions, target.payload.note);
        if (!result.ok) throw new Error(result.reason);
      },
    },
  ];
}
