import { useEffect, useState, type ReactElement } from "react";
import { useRenderContext } from "sytui";
import { SETTING_CHANGE_CHOICES } from "../../../../../packages/protocol/src/event-contract.ts";
import type { AskEntity } from "../../state/entities.ts";
import { useStore } from "../../state/store.ts";
import { Button } from "../../ui/button.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { MoreBelow, useMoreBelow } from "../../ui/more-below.tsx";
import { cardLimit, COMPACT_BELOW_ROWS, type Asks } from "./model.ts";

/**
 * The approval card for a settings change the agent proposed: the setting, its value today and
 * where that comes from, and the exact value proposed. Nothing is applied until a choice here:
 * decline, until SyPi restarts, or save. The primary action is the one that keeps the change.
 */
export function SettingChangeCard({
  ask,
  asks,
}: {
  readonly ask: AskEntity & { readonly change: NonNullable<AskEntity["change"]> };
  readonly asks: Asks;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const { gap, padCard } = theme.spacing[config.density];
  const ui = useStore(asks.ui, (state) => state);
  const { rows } = useRenderContext().viewport;
  const limit = cardLimit(config.ask, rows);
  const more = useMoreBelow();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    // Presses are ignored this long after the card appears, so keys typed for the composer approve nothing.
    const timer = setTimeout(() => setReady(true), config.ask.settingGuardMillis);
    return () => clearTimeout(timer);
  }, [config.ask.settingGuardMillis]);
  const seen = asks.inspect(ask.change);
  const text = config.ask;
  const rowsOf: readonly (readonly [string, string])[] = [
    [text.settingKey, ask.change.key],
    ...(seen.ok
      ? ([
          [text.settingNow, seen.from],
          [text.settingSource, seen.source],
        ] as const)
      : []),
    [text.settingProposed, ask.change.value],
    // The long description goes last so the exact change is in view before the card scrolls.
    ...(seen.ok
      ? ([
          [text.settingAllowed, seen.allowed],
          ...(seen.restart ? [["", text.settingRestart] as const] : []),
          [text.settingMeaning, seen.description],
        ] as const)
      : []),
  ];
  // A client that cannot inspect the change leaves the card to another window; it still shows every choice.
  const choices = [
    SETTING_CHANGE_CHOICES.decline,
    ...(!seen.ok || seen.session ? [SETTING_CHANGE_CHOICES.session] : []),
    ...(!seen.ok || seen.save ? [SETTING_CHANGE_CHOICES.save] : []),
  ];
  return (
    <div
      className={`flex flex-col min-h-0 shrink ${gap} border border-warning bg-surface rounded-dialog ${padCard} ${theme.typography.body}`}
      style={{ maxHeight: `${limit}rem` }}
    >
      <div className={`flex flex-row items-center shrink-0 ${gap} ${theme.typography.chrome}`}>
        <span className="text-warning">{theme.icons.warning}</span>
        <span className={`${theme.typography.strong} text-warning flex-1`}>
          {text.settingTitle}
        </span>
      </div>
      <div className="flex flex-col min-h-[3rem] shrink overflow-y-auto" {...more.track}>
        {rowsOf.map(([label, value]) => (
          <div key={label} className={`flex flex-row shrink-0 ${gap}`}>
            <span className="w-[10ch] shrink-0 text-subtle">{label}</span>
            <span className={`${theme.typography.strong} flex-1 min-w-0 text-ink break-words`}>
              {value}
            </span>
          </div>
        ))}
      </div>
      {more.below && <MoreBelow />}
      {ui.failure !== undefined && (
        <span className="text-danger shrink-0">{`${text.failed}: ${ui.failure}`}</span>
      )}
      <div className={`flex flex-row items-center justify-end flex-wrap shrink-0 ${gap}`}>
        {choices.map((label, index) => (
          <Button
            key={label}
            label={label}
            variant={
              index === choices.length - 1 ? "primary" : index === 0 ? "cancel" : "secondary"
            }
            size={rows < COMPACT_BELOW_ROWS ? "compact" : undefined}
            iconOnly={false}
            onPress={() => {
              if (ready) void asks.choose(label);
            }}
          />
        ))}
      </div>
    </div>
  );
}
