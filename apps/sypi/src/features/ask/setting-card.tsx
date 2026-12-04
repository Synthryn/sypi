import { useEffect, useState, type ReactElement } from "react";
import { useRenderContext } from "sytui";
import { SETTING_CHANGE_CHOICES } from "../../../../../packages/protocol/src/event-contract.ts";
import type { AskEntity } from "../../state/entities.ts";
import { useStore } from "../../state/store.ts";
import { Button } from "../../ui/button.tsx";
import { DockActions, DockCard, DockHeader } from "../../ui/dock-card.tsx";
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
  const { gap } = theme.spacing[config.density];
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
  // Only what the agent's proposal allows: a plain write offers "until restart", the `/save` address offers "save".
  const offered = new Set(ask.options.map((option) => option.label));
  const choices = Object.values(SETTING_CHANGE_CHOICES).filter(
    (label) =>
      offered.has(label) &&
      (label === SETTING_CHANGE_CHOICES.decline ||
        !seen.ok ||
        (label === SETTING_CHANGE_CHOICES.session ? seen.session : seen.save)),
  );
  return (
    <DockCard maxRows={limit}>
      <DockHeader icon="warning" tone="warning" title={text.settingTitle} />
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
      {more.below && <MoreBelow scroller={more.scroller} />}
      {ui.failure !== undefined && (
        <span className="text-danger shrink-0">{`${text.failed}: ${ui.failure}`}</span>
      )}
      <DockActions>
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
      </DockActions>
    </DockCard>
  );
}
