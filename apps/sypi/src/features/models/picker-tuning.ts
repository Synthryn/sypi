import type { ActionResult } from "../../actions/registry.ts";
import type { TierControl } from "../../config/domains/model-tuning.ts";
import type { ModelEntry } from "../../runtime/models.ts";
import { nextModelTier } from "./model.ts";
import { windowToSave } from "./window.ts";

/** What the picker saves of a model's request tuning. */
export interface TuningDeps {
  /** Sets a tier setting; the reason it could not be saved otherwise. */
  readonly setTier: (control: TierControl, value: string) => ActionResult;
  /** Sets the tier of a model id, or clears it; the reason it could not be saved otherwise. */
  readonly setModelTier: (model: string, tier: string | undefined) => ActionResult;
  /** Sets the context window of a model id in tokens, or clears it for the standard one. */
  readonly setContextWindow: (model: string, tokens: number | undefined) => ActionResult;
}

/** The picker's tier and window controls: each saves, then asks the runtime for the list again. */
export function tuningActions(
  deps: TuningDeps,
  after: { readonly failed: (reason: string) => void; readonly refresh: () => Promise<void> },
) {
  const save = async (saved: ActionResult): Promise<void> => {
    if (!saved.ok) return after.failed(saved.reason);
    await after.refresh();
  };
  return {
    /** Moves the tier `control` to its next value. */
    cycleTier: (control: TierControl, current: string): Promise<void> => {
      const values = control.setting.options ?? [];
      const next = values[(values.indexOf(current) + 1) % values.length] ?? "unset";
      return save(deps.setTier(control, next));
    },
    /** Moves the tier chosen for `entry` to its next value and refreshes the list. */
    cycleModelTier: (entry: ModelEntry, current: string | undefined): Promise<void> =>
      save(deps.setModelTier(entry.model, nextModelTier(entry, current))),
    /** Chooses the window of `tokens` for `entry`; the standard window clears the choice. */
    chooseContextWindow: (entry: ModelEntry, tokens: number): Promise<void> =>
      save(deps.setContextWindow(entry.model, windowToSave(entry, tokens))),
  };
}
