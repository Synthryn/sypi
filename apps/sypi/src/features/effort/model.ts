import type { ModelControls } from "../../../../../packages/protocol/src/model-controls.ts";

export const LEVELS = ["low", "medium", "high", "max"] as const;
export type Level = (typeof LEVELS)[number];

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

/** The controls with the effort replaced (or removed); thinking and budget carry over. */
export function withEffort(controls: ModelControls | undefined, effort: string | undefined) {
  const { effort: _before, ...rest } = controls ?? {};
  const next: ModelControls = effort === undefined ? rest : { ...rest, effort };
  return Object.keys(next).length === 0 ? undefined : next;
}
