import type { ReactElement } from "react";
import { SETTING_CHANGE_CHOICES } from "../../../../../packages/protocol/src/event-contract.ts";
import type { AskEntity } from "../../state/entities.ts";
import { useStore } from "../../state/store.ts";
import { Button } from "../../ui/button.tsx";
import { GrantButton } from "../../ui/grant-button.tsx";
import { DockActions, DockCard, DockHeader, useRoomy } from "../../ui/dock-card.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { OptionNotes } from "./words.tsx";
import { useGuard } from "../../ui/press-guard.ts";
import { useAllowGate } from "../../ui/read-to-end.tsx";
import { cardLimit, isBare, type Asks } from "./model.ts";
import { useCardRows } from "../../ui/card-rows.ts";
import { useMetrics } from "../../ui/metrics.ts";

/**
 * The approval card for a settings change the agent proposed: the setting, its value today and
 * where that comes from, and the exact value proposed. Nothing is applied until a choice here:
 * decline, or, once the whole change was shown, until SyPi restarts or save. The primary action is
 * the one that keeps the change.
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
  const rows = useCardRows();
  const limit = cardLimit(config.ask, rows);
  const roomy = useRoomy();
  const { tight, fingers } = useMetrics();
  const bare = isBare(limit, fingers);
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
  const ready = useGuard(text.settingGuardMillis);
  const gate = useAllowGate(
    JSON.stringify([ask.id, rowsOf, choices, ask.options, bare]),
    text.settingGuardMillis,
  );
  return (
    <DockCard maxRows={limit} crowded={tight}>
      {!bare && <DockHeader icon="warning" tone="warning" title={text.settingTitle} />}
      <div
        key={gate.bodyKey}
        ref={gate.scroller}
        className={`flex flex-col ${bare ? "min-h-[2rem]" : "min-h-[3rem]"} shrink overflow-y-auto ${roomy ? "mt-row-1" : ""}`}
        {...gate.track}
      >
        {rowsOf.map(([label, value]) => (
          <div key={label} className={`flex flex-row shrink-0 ${gap}`}>
            <span className="w-[10ch] shrink-0 text-subtle">{label}</span>
            <span className={`${theme.typography.strong} flex-1 min-w-0 text-ink break-words`}>
              {value}
            </span>
          </div>
        ))}
        <OptionNotes
          options={ask.options.filter(({ label }) => choices.some((c) => c === label))}
        />
      </div>
      {gate.moreBelow}
      {ui.failure !== undefined && (
        <span className="text-danger shrink-0">{`${text.failed}: ${ui.failure}`}</span>
      )}
      <DockActions>
        {choices.map((label, index) => {
          const answer = (): void => void asks.choose(label);
          return label === SETTING_CHANGE_CHOICES.decline ? (
            <Button
              key={label}
              label={label}
              variant="cancel"
              iconOnly={false}
              className="max-w-full"
              onPress={() => {
                if (ready) answer();
              }}
            />
          ) : (
            <GrantButton
              key={label}
              rest={gate.rest}
              label={label}
              primary={index === choices.length - 1}
              onPress={() => gate.allow(answer)}
            />
          );
        })}
      </DockActions>
    </DockCard>
  );
}
