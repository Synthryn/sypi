import type { ControlResult } from "../../runtime/control.ts";
import type { LeftoverSource, LeftoverView } from "../../runtime/leftovers.ts";
import { createStore, type Store } from "../../state/create-store.ts";

export const LEFTOVER_ACTIONS = {
  apply: "leftovers.apply",
  discard: "leftovers.discard",
} as const;

export function rowText(template: string, item: LeftoverView): string {
  const values: Record<string, string> = {
    branch: item.branch,
    count: String(item.files.length),
    files: item.files.join(", "),
  };
  return template.replace(/\{(\w+)\}/gu, (whole, name: string) => values[name] ?? whole);
}

interface LeftoversUi {
  readonly failure: string | undefined;
  /** The leftovers a question lists before all of them are applied. */
  readonly asking: readonly LeftoverView[] | undefined;
}

export interface LeftoverControl {
  readonly ui: Store<LeftoversUi>;
  /** The leftovers `ids`, or every one when omitted; stops at the first the runtime refuses. */
  readonly settle: (action: "apply" | "discard", ids?: readonly string[]) => Promise<ControlResult>;
  /** Shows what applying every leftover would change; `applyAsked` applies exactly those. */
  readonly askApply: () => ControlResult;
  readonly applyAsked: () => Promise<ControlResult>;
  readonly cancel: () => void;
}

const NOTHING_LEFT: ControlResult = { ok: false, reason: "nothing was left over" };

export function createLeftoverControl(source: LeftoverSource): LeftoverControl {
  const ui = createStore<LeftoversUi>({ failure: undefined, asking: undefined });
  const settle: LeftoverControl["settle"] = async (action, ids) => {
    const targets = source.items.get().filter((item) => ids === undefined || ids.includes(item.id));
    if (targets.length === 0) return NOTHING_LEFT;
    for (const item of targets) {
      const result = await source.settle(item.id, action);
      if (!result.ok) {
        ui.set((state) => ({ ...state, failure: result.reason }));
        return result;
      }
    }
    ui.set((state) => ({ ...state, failure: undefined }));
    return { ok: true };
  };
  const cancel = (): void => ui.set((state) => ({ ...state, asking: undefined }));
  return {
    ui,
    settle,
    askApply() {
      const asking = source.items.get();
      if (asking.length === 0) return NOTHING_LEFT;
      ui.set((state) => ({ ...state, asking }));
      return { ok: true };
    },
    applyAsked() {
      const ids = (ui.get().asking ?? []).map(({ id }) => id);
      cancel();
      return settle("apply", ids);
    },
    cancel,
  };
}
