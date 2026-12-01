import { useEffect, useState, type ReactElement } from "react";
import type { AskEntity } from "../../state/entities.ts";
import { useStore } from "../../state/store.ts";
import { useRenderContext } from "sytui";
import { Button } from "../../ui/button.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { MoreBelow, useMoreBelow } from "../../ui/more-below.tsx";
import { cardLimit, COMPACT_BELOW_ROWS, type Asks } from "./model.ts";

/** Presses are ignored this long after the card appears, so keys typed for the composer answer nothing. */
const SETTLE_MS = 1000;

/**
 * A request the app puts to the person for a package: who asks comes from the app's own record
 * (`origin`), never from the question's words. The host lists the safe option first (it holds the
 * focus) and the last option is the primary action; nothing is accepted for the first second.
 */
export function PermissionCard({
  ask,
  origin,
  asks,
}: {
  readonly ask: AskEntity;
  readonly origin: { readonly id: string; readonly origin: string };
  readonly asks: Asks;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const { gap, padCard } = theme.spacing[config.density];
  const ui = useStore(asks.ui, (state) => state);
  // Like a question card, it never takes more than its share of the screen: the words scroll inside it.
  const { rows } = useRenderContext().viewport;
  const limit = cardLimit(config.ask, rows);
  const more = useMoreBelow();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div
      className={`flex flex-col min-h-0 shrink ${gap} border border-warning bg-surface ${theme.radius.card} ${padCard} ${theme.typography.body}`}
      style={{ maxHeight: `${limit}rem` }}
    >
      <div className={`flex flex-row items-center shrink-0 ${gap} ${theme.typography.chrome}`}>
        <span className="text-warning">{theme.icons.warning}</span>
        <span className={`${theme.typography.strong} text-warning flex-1`}>
          {config.ask.permissionTitle}
        </span>
      </div>
      <div className={`flex flex-col min-h-[3rem] shrink overflow-y-auto ${gap}`} {...more.track}>
        <div className="flex flex-col shrink-0">
          <span className={`${theme.typography.strong} text-ink break-words`}>{origin.id}</span>
          <span className="text-subtle break-words">{origin.origin}</span>
        </div>
        <span className="text-ink break-words shrink-0">{ask.question}</span>
      </div>
      {more.below && <MoreBelow />}
      {ui.failure !== undefined && (
        <span className="text-danger shrink-0">{`${config.ask.failed}: ${ui.failure}`}</span>
      )}
      <div className={`flex flex-row items-center justify-end flex-wrap shrink-0 ${gap}`}>
        {ask.options.map((option, index) => (
          <Button
            key={option.label}
            label={option.label}
            variant={index === ask.options.length - 1 ? "primary" : "secondary"}
            size={rows < COMPACT_BELOW_ROWS ? "compact" : undefined}
            iconOnly={false}
            onPress={() => {
              if (ready) void asks.choose(option.label);
            }}
          />
        ))}
      </div>
    </div>
  );
}
