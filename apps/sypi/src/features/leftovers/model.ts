import type { ControlResult } from "../../runtime/control.ts";
import type { LeftoverSource, LeftoverView } from "../../runtime/leftovers.ts";
import { createStore, type Store } from "../../state/create-store.ts";

export const LEFTOVER_ACTIONS = {
  apply: "leftovers.apply",
  discard: "leftovers.discard",
} as const;

/** `template` with `{branch}`, `{count}` and `{files}` filled in. */
export function rowText(template: string, item: LeftoverView): string {
  const values: Record<string, string> = {
    branch: item.branch,
    count: String(item.files.length),
    files: item.files.join(", "),
  };
  return template.replace(/\{(\w+)\}/gu, (whole, name: string) => values[name] ?? whole);
}

export interface LeftoversUi {
  readonly failure: string | undefined;
}

export interface LeftoverControl {
  readonly ui: Store<LeftoversUi>;
  /** One leftover, or every one when `id` is omitted; stops at the first the runtime refuses. */
  readonly settle: (action: "apply" | "discard", id?: string) => Promise<ControlResult>;
}

export function createLeftoverControl(source: LeftoverSource): LeftoverControl {
  const ui = createStore<LeftoversUi>({ failure: undefined });
  const settle = async (action: "apply" | "discard", id?: string): Promise<ControlResult> => {
    const targets = source.items.get().filter((item) => id === undefined || item.id === id);
    if (targets.length === 0) return { ok: false, reason: "nothing was left over" };
    for (const item of targets) {
      const result = await source.settle(item.id, action);
      if (!result.ok) {
        ui.set({ failure: result.reason });
        return result;
      }
    }
    ui.set({ failure: undefined });
    return { ok: true };
  };
  return { ui, settle };
}
