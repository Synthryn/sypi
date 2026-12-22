import type { ActionResult } from "../../actions/registry.ts";
import { effortDefault, type TierControl } from "../../config/domains/model-tuning.ts";
import type { ModelEntry } from "../../runtime/models.ts";
import {
  RECOMMENDED_MODEL_SOURCES,
  type ModelSource,
} from "../../../../../packages/runtime/src/providers/_catalogs/types.ts";
import { nextModelTier } from "./model.ts";
import { windowToSave } from "./window.ts";

/** The efforts a model can start with, in the order the row moves through them. */
const EFFORT_CHOICES: readonly string[] = effortDefault.options ?? [];

/** What the picker saves of a model's request tuning. */
export interface TuningDeps {
  readonly setTier: (control: TierControl, value: string) => ActionResult;
  readonly setModelTier: (model: string, tier: string | undefined) => ActionResult;
  /** Sets the context window of a model id in tokens, or clears it for the standard one. */
  readonly setContextWindow: (model: string, tokens: number | undefined) => ActionResult;
  readonly setSources: (sources: readonly ModelSource[]) => ActionResult;
  /** Keeps the catalog hint hidden (`models.catalogHintDismissed`); the reason it could not be saved otherwise. */
  readonly dismissCatalogHint: () => ActionResult;
  /** Sets `effort.default`, the effort a model starts with; the reason it could not be saved otherwise. */
  readonly setEffortDefault: (value: string) => ActionResult;
}

/** The picker's tier and window controls: each saves, then asks the runtime for the list again. */
export function tuningActions(
  deps: TuningDeps,
  after: {
    readonly failed: (reason: string) => void;
    readonly refresh: () => Promise<void>;
    readonly rerender: () => void;
    /** The notice said after the catalogs were turned on. */
    readonly catalogsOn: () => string;
  },
) {
  const save = async (saved: ActionResult): Promise<void> => {
    if (!saved.ok) return after.failed(saved.reason);
    await after.refresh();
  };
  return {
    cycleTier: (control: TierControl, current: string): Promise<void> => {
      const values = control.setting.options ?? [];
      const next = values[(values.indexOf(current) + 1) % values.length] ?? "unset";
      return save(deps.setTier(control, next));
    },
    cycleModelTier: (entry: ModelEntry, current: string | undefined): Promise<void> =>
      save(deps.setModelTier(entry.model, nextModelTier(entry, current))),
    /** Turns the public model catalogs on (every recommended source) and lists the models again. */
    async turnOnCatalogs(): Promise<ActionResult> {
      const saved = deps.setSources(RECOMMENDED_MODEL_SOURCES);
      if (!saved.ok) return saved;
      await after.refresh();
      return { ok: true, message: after.catalogsOn() };
    },
    dismissCatalogHint: (): ActionResult => {
      const saved = deps.dismissCatalogHint();
      if (saved.ok) after.rerender();
      return saved;
    },
    /** Moves the effort models start with to the one after `current`. */
    cycleEffort: (current: string): ActionResult => {
      const next = EFFORT_CHOICES[(EFFORT_CHOICES.indexOf(current) + 1) % EFFORT_CHOICES.length];
      return deps.setEffortDefault(next ?? "auto");
    },
    effortChoices: EFFORT_CHOICES.map((level) => ({ id: level, label: level })),
    setEffort: (level: string): ActionResult => deps.setEffortDefault(level),
    /** Chooses the window of `tokens` for `entry`; the standard window clears the choice. */
    chooseContextWindow: (entry: ModelEntry, tokens: number): Promise<void> =>
      save(deps.setContextWindow(entry.model, windowToSave(entry, tokens))),
  };
}
