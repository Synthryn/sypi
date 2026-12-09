import type { ModelControls } from "../../../../../packages/protocol/src/model-controls.ts";
import { EFFORT_LEVELS, type EffortLevel } from "../../config/domains/model-tuning.ts";

export const LEVELS = EFFORT_LEVELS;
export type Level = EffortLevel;

export interface EffortRequest {
  /** `undefined`: back to the model's own default. */
  readonly level: Level | undefined;
  /** Only the next prompt; otherwise the rest of the session. */
  readonly once: boolean;
}

/** `high`, `high next`, `default`: the level word, then optionally `next`. */
export function parseEffort(argument: string | undefined): EffortRequest | undefined {
  const [word, scope, ...rest] = (argument ?? "").toLowerCase().split(/\s+/u).filter(Boolean);
  const level = LEVELS.find((candidate) => candidate === word);
  if (rest.length > 0 || (scope !== undefined && scope !== "next")) return undefined;
  if (level === undefined && word !== "default") return undefined;
  return { level, once: scope === "next" };
}

/**
 * The model's own word for a level: `max` is the highest the model takes (providers call it `max`,
 * `xhigh` or just `high`); the others must be levels the model lists. `undefined` when it has none.
 */
export function effortFor(level: Level, efforts: readonly string[]): string | undefined {
  return level === "max" ? efforts.at(-1) : efforts.find((candidate) => candidate === level);
}

/** What a model needs to turn a level into controls: its effort words, or else its budget range. */
interface LevelModel {
  readonly efforts: readonly string[];
  readonly budget?: { readonly min: number; readonly max: number };
}

/**
 * The controls after choosing a level (`undefined`: back to the model's own); thinking carries over,
 * and so does a budget unless the model takes a budget instead of effort words.
 */
export function withLevel(
  controls: ModelControls | undefined,
  level: ModelControls | undefined,
  model: LevelModel,
) {
  const { effort: _effort, budget, ...rest } = controls ?? {};
  const keepBudget = budget !== undefined && !(model.efforts.length === 0 && model.budget);
  const next: ModelControls = { ...rest, ...(keepBudget ? { budget } : {}), ...level };
  return Object.keys(next).length === 0 ? undefined : next;
}

/**
 * The controls a level stands for on a model: its effort word, or for a model that takes a thinking
 * budget instead, the budget the person set for the level (`effort.budgets`) held to the model's range.
 */
export function controlsFor(
  level: Level,
  model: LevelModel,
  budgets: Readonly<Partial<Record<Level, number>>>,
): ModelControls | undefined {
  const effort = effortFor(level, model.efforts);
  if (effort !== undefined) return { effort };
  const tokens = budgets[level];
  return tokens === undefined || model.budget === undefined
    ? undefined
    : { budget: Math.min(model.budget.max, Math.max(model.budget.min, tokens)) };
}

/** The controls `effort.default` gives a model when it is chosen; none when unset or `auto` (decided per prompt) or the model has no such level. */
export function startingControls(
  model: LevelModel,
  config: {
    readonly effortDefault: "auto" | "default" | Level;
    readonly effortBudgets: Readonly<Partial<Record<Level, number>>>;
  },
): ModelControls | undefined {
  return config.effortDefault === "default" || config.effortDefault === "auto"
    ? undefined
    : controlsFor(config.effortDefault, model, config.effortBudgets);
}

/**
 * The level after `current` for a key that cycles: `default` first, then each level the model takes
 * (levels sharing a word with a lower one are skipped), then back to `default`.
 */
export function nextLevelWord(
  current: ModelControls | undefined,
  model: LevelModel,
  budgets: Readonly<Partial<Record<Level, number>>>,
): string {
  const steps: { readonly word: string; readonly controls: ModelControls | undefined }[] = [
    { word: "default", controls: undefined },
  ];
  for (const level of LEVELS) {
    const controls = controlsFor(level, model, budgets);
    const seen = steps.some((step) => JSON.stringify(step.controls) === JSON.stringify(controls));
    if (controls !== undefined && !seen) steps.push({ word: level, controls });
  }
  const at = steps.findIndex(
    (step) =>
      (step.controls?.effort ?? step.controls?.budget) === (current?.effort ?? current?.budget),
  );
  return steps[(at + 1) % steps.length]?.word ?? "default";
}
