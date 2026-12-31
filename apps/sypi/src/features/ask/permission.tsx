import type { ReactElement } from "react";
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
 * A request the app puts to the person for a package: who asks comes from the app's own record
 * (`origin`), never from the question's words. The host lists the safe option first (it holds the
 * focus) and the last option is the primary action. Nothing is taken until the press guard has
 * passed, and nothing but that first option before the whole request was shown.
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
  const ui = useStore(asks.ui, (state) => state);
  // Like a question card, it never takes more than its share of the screen: the words scroll inside it.
  const rows = useCardRows();
  const limit = cardLimit(config.ask, rows);
  const roomy = useRoomy();
  const { tight, fingers } = useMetrics();
  const bare = isBare(limit, fingers);
  const ready = useGuard(config.ask.permissionGuardMillis);
  const gate = useAllowGate(
    JSON.stringify([ask.id, origin, ask.question, ask.options, bare]),
    config.ask.permissionGuardMillis,
  );
  return (
    <DockCard maxRows={limit} crowded={tight}>
      {!bare && <DockHeader icon="warning" tone="warning" title={config.ask.permissionTitle} />}
      {/* Air between the title, who asks and the question where the window has the rows for it. */}
      <div
        key={gate.bodyKey}
        ref={gate.scroller}
        className={`flex flex-col ${bare ? "min-h-[2rem]" : "min-h-[3rem]"} shrink overflow-y-auto ${roomy ? "mt-row-1 gap-y-row-1" : ""}`}
        {...gate.track}
      >
        <div className={`flex shrink-0 ${bare ? "flex-row flex-wrap gap-x-1" : "flex-col"}`}>
          <span className={`${theme.typography.strong} text-ink break-words`}>{origin.id}</span>
          <span className="text-subtle break-words">{origin.origin}</span>
        </div>
        <span className="text-ink break-words shrink-0">{ask.question}</span>
        <OptionNotes options={ask.options} />
      </div>
      {gate.moreBelow}
      {ui.failure !== undefined && (
        <span className="text-danger shrink-0">{`${config.ask.failed}: ${ui.failure}`}</span>
      )}
      <DockActions>
        {ask.options.map(({ label }, index) => {
          const answer = (): void => void asks.choose(label);
          return index === 0 ? (
            <Button
              key={label}
              label={label}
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
              primary={index === ask.options.length - 1}
              onPress={() => gate.allow(answer)}
            />
          );
        })}
      </DockActions>
    </DockCard>
  );
}
