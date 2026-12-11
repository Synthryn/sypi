import type { ReactElement } from "react";
import type { ActionRegistry } from "../../actions/registry.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useActionLabel } from "./label.ts";
import { fillActions, tipIndex } from "./model.ts";

/** The tip of the day on the welcome card: one line, rotating by the day or by launch. */
export function TipLine({
  actions,
  now,
  seed,
}: {
  readonly actions: ActionRegistry;
  readonly now: () => number;
  /** A number in [0, 1) fixed for this launch. */
  readonly seed: number;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const actionText = useActionLabel(actions);
  const { tips, tipsEnabled, tipMode, text } = config.tour;
  if (!tipsEnabled || tips.length === 0) return null;
  const tip = tips[tipIndex(tipMode, tips.length, now(), seed)] ?? "";
  const label = text["tipLabel"] ?? "";
  return (
    <div className={`flex flex-row flex-wrap justify-center gap-x-1 ${theme.typography.chrome}`}>
      {label !== "" && <span className="text-accent shrink-0">{label}</span>}
      <span className="text-subtle break-words text-center">{fillActions(tip, actionText)}</span>
    </div>
  );
}
