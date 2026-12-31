import { useEffect, useState, type ReactElement } from "react";
import { hearKeys } from "../../actions/chord-hint.tsx";
import type { AskEntity } from "../../state/entities.ts";
import { useStore } from "../../state/store.ts";
import { Button } from "../../ui/button.tsx";
import { DockActions, DockCard, DockHeader, useRoomy } from "../../ui/dock-card.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { MoreBelow, useMoreBelow } from "../../ui/more-below.tsx";
import { cardLimit, isBare, type Asks } from "./model.ts";
import { useCardRows } from "../../ui/card-rows.ts";
import { useMetrics } from "../../ui/metrics.ts";

/**
 * Calls `done` once `millis` have passed without such a key; each one meanwhile starts the wait
 * again, so a held Enter gets through nothing on a terminal that reports repeats as presses.
 * Returns the way to give up.
 */
export function afterQuiet(millis: number, done: () => void): () => void {
  const finish = (): void => {
    stop();
    done();
  };
  let timer = setTimeout(finish, millis);
  const unheard = hearKeys((chord) => {
    // Only a key that may answer: Enter and Space press what has the focus, chords name theirs.
    if (chord !== "enter" && chord !== "space" && !chord.includes("+")) return;
    clearTimeout(timer);
    timer = setTimeout(finish, millis);
  });
  const stop = (): void => {
    clearTimeout(timer);
    unheard();
  };
  return stop;
}

/**
 * False until the card has been up for `millis` with the accepting keys quiet, so keys meant for
 * the composer answer nothing; 0 is no wait.
 */
export function useGuard(millis: number): boolean {
  const [ready, setReady] = useState(millis <= 0);
  useEffect(() => (millis > 0 ? afterQuiet(millis, () => setReady(true)) : undefined), [millis]);
  return ready;
}

/**
 * A request the app puts to the person for a package: who asks comes from the app's own record
 * (`origin`), never from the question's words. The host lists the safe option first (it holds the
 * focus) and the last option is the primary action; nothing is accepted until the guard has passed.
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
  const more = useMoreBelow();
  const ready = useGuard(config.ask.permissionGuardMillis);
  const roomy = useRoomy();
  const { tight, fingers } = useMetrics();
  const bare = isBare(limit, fingers);
  return (
    <DockCard maxRows={limit} crowded={tight}>
      {!bare && <DockHeader icon="warning" tone="warning" title={config.ask.permissionTitle} />}
      {/* Air between the title, who asks and the question where the window has the rows for it. */}
      <div
        className={`flex flex-col ${bare ? "min-h-[2rem]" : "min-h-[3rem]"} shrink overflow-y-auto ${roomy ? "mt-row-1 gap-y-row-1" : ""}`}
        {...more.track}
      >
        <div className={`flex shrink-0 ${bare ? "flex-row gap-1" : "flex-col"}`}>
          <span className={`${theme.typography.strong} text-ink break-words`}>{origin.id}</span>
          <span className={`text-subtle ${bare ? "min-w-0 truncate" : "break-words"}`}>
            {origin.origin}
          </span>
        </div>
        <span className="text-ink break-words shrink-0">{ask.question}</span>
      </div>
      <MoreBelow below={more.below} scroller={more.scroller} />
      {ui.failure !== undefined && (
        <span className="text-danger shrink-0">{`${config.ask.failed}: ${ui.failure}`}</span>
      )}
      <DockActions>
        {ask.options.map((option, index) => (
          <Button
            key={option.label}
            label={option.label}
            variant={index === ask.options.length - 1 ? "primary" : "secondary"}
            iconOnly={false}
            className="max-w-full"
            onPress={() => {
              if (ready) void asks.choose(option.label);
            }}
          />
        ))}
      </DockActions>
    </DockCard>
  );
}
