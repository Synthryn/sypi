import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { TextArea, useRenderContext, type DirectHandle } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { AskEntity } from "../../state/entities.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { testIdKey } from "../../ui/test-id.ts";
import { Button } from "../../ui/button.tsx";
import { px } from "../../ui/space.ts";
import { useMetrics } from "../../ui/metrics.ts";
import { MoreBelow, useMoreBelow } from "../../ui/more-below.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { revealIn } from "../extensions/reveal.ts";
import { KeyHints } from "../key-hints.tsx";
import { PermissionCard } from "./permission.tsx";
import { SettingChangeCard } from "./setting-card.tsx";
import { fill } from "../../text/template.ts";
import {
  isDialog,
  cardLimit,
  COMPACT_BELOW_ROWS,
  sameQueue,
  selectAskQueue,
  timeLeft,
  type Asks,
} from "./model.ts";
import { fieldInk } from "../../ui/text-box.tsx";

interface KeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

/** The seconds clock of a countdown: re-reads the time every second while `active`. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/** A chip: small proportional label on a soft background. */
function Chip({ tone, children }: { readonly tone: string; readonly children: ReactNode }) {
  const { theme } = useEnvironment();
  return (
    <span className={`px-chip-x ${tone} rounded-chip ${theme.typography.chrome}`}>{children}</span>
  );
}

/**
 * The question card above the composer: the oldest question the model asked and is waiting on,
 * its options as radio or checkbox cards, a free-text field, and Submit and Skip.
 */
export function AskDock({
  client,
  asks,
  actions,
}: {
  readonly client: ClientStore;
  readonly asks: Asks;
  readonly actions: ActionRegistry;
}): ReactElement | null {
  const { current, queued } = useStore(client, selectAskQueue, sameQueue);
  return current === undefined ? null : (
    <PermissionOrAsk key={current.id} ask={current} queued={queued} asks={asks} actions={actions} />
  );
}

/** A question the app itself asked for a package is a permission card, whatever its words say. */
function PermissionOrAsk(props: {
  readonly ask: AskEntity;
  readonly queued: number;
  readonly asks: Asks;
  readonly actions: ActionRegistry;
}): ReactElement {
  const { page } = useMetrics();
  // The docked card keeps the page margin the composer and the approval card keep.
  return (
    <div className={`flex flex-col min-h-0 shrink ${px(page)}`}>
      {props.ask.change !== undefined ? (
        <SettingChangeCard ask={{ ...props.ask, change: props.ask.change }} asks={props.asks} />
      ) : props.ask.origin === undefined || isDialog(props.ask) ? (
        <AskCard {...props} />
      ) : (
        <PermissionCard ask={props.ask} origin={props.ask.origin} asks={props.asks} />
      )}
    </div>
  );
}

function AskCard({
  ask,
  queued,
  asks,
  actions,
}: {
  readonly ask: AskEntity;
  readonly queued: number;
  readonly asks: Asks;
  readonly actions: ActionRegistry;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const settings = config.ask;
  const ui = useStore(asks.ui, (state) => state);
  const text = ask.mode === "text";
  const multiple = ask.mode === "multiple";
  // A plugin's select or confirm takes its options only; the host reads typed words from an input dialog alone.
  const typing = text || !isDialog(ask);
  const keys = useRef<DirectHandle>(null);
  const field = useRef<DirectHandle>(null);
  const now = useNow(ask.deadline !== null && settings.showCountdown);
  const { gap, padCard } = theme.spacing[config.density];
  // The card never takes more than its share of the screen: the options scroll inside it.
  const { rows: screenRows } = useRenderContext().viewport;
  const limit = cardLimit(settings, screenRows);
  const list = useRef<DirectHandle>(null);
  const metrics = useMetrics();
  const more = useMoreBelow();
  // A short window keeps the answers one row tall so the question keeps its room.
  const size = screenRows < COMPACT_BELOW_ROWS ? "compact" : undefined;
  const options = useRef<(DirectHandle | null)[]>([]);
  // The option under the cursor stays on screen while the list scrolls.
  const reveal = (): void => {
    const row = options.current[ui.cursor];
    if (row) revealIn(list.current, row);
  };
  useEffect(reveal, [ui.cursor]);

  // The card takes the keys when it appears and hands them back to the composer when it goes.
  useEffect(() => {
    (text ? field : keys).current?.focus();
    return () => {
      if (actions.get("composer.focus") !== undefined) void actions.run("composer.focus");
    };
  }, [actions, text]);
  const refocus = (): void => (text ? field : keys).current?.focus();

  const onKeyDown = (event: KeyEvent): void => {
    if (event.modifiers.length > 0) return;
    const handled = (run: () => void): void => {
      event.preventDefault();
      event.stopPropagation();
      run();
    };
    if (event.key === "Escape") {
      handled(() => void asks.skip());
    } else if (event.key === "Enter") {
      handled(() => void asks.submit());
    } else if (event.key === "Tab" && typing && !text) {
      handled(() => field.current?.focus());
    }
  };
  const onChoiceKey = (event: KeyEvent): void => {
    if (event.modifiers.length > 0) return;
    const digit = /^[1-9]$/u.test(event.key) ? Number(event.key) - 1 : undefined;
    const run: (() => void) | undefined =
      event.key === "ArrowDown"
        ? () => asks.move(1)
        : event.key === "ArrowUp"
          ? () => asks.move(-1)
          : event.key === " "
            ? () => asks.pickCursor()
            : digit === undefined
              ? undefined
              : () => asks.pick(digit);
    if (run === undefined) return onKeyDown(event);
    event.preventDefault();
    event.stopPropagation();
    run();
  };
  const onFieldKey = (event: KeyEvent): void => {
    if (event.key === "Escape" && !text) {
      event.preventDefault();
      event.stopPropagation();
      keys.current?.focus();
      return;
    }
    if (event.key === "Tab" && !text) {
      event.preventDefault();
      event.stopPropagation();
      keys.current?.focus();
      return;
    }
    onKeyDown(event);
  };

  const hints = text
    ? settings.hintsText
    : multiple
      ? typing
        ? settings.hintsMultiple
        : settings.hintsDialogMultiple
      : typing
        ? settings.hintsSingle
        : settings.hintsDialogSingle;
  const press = (run: () => void) => () => {
    run();
    refocus();
  };

  return (
    <div
      className={`flex flex-col min-h-0 shrink border border-border bg-surface rounded-dialog ${padCard.replace(/^p-/u, "px-")} ${theme.typography.body}`}
      style={{ maxHeight: `${limit}rem` }}
    >
      <div className={`flex flex-row items-center shrink-0 ${gap} ${theme.typography.chrome}`}>
        <span className="text-accent">{theme.icons.info}</span>
        <span className={`${theme.typography.strong} text-accent flex-1`}>{settings.title}</span>
        {queued > 0 && (
          <Chip tone="bg-raised text-subtle">{fill(settings.queue, { count: queued })}</Chip>
        )}
        {ask.deadline !== null && settings.showCountdown && (
          <Chip tone="bg-warning-soft text-warning">
            {fill(settings.countdown, { time: timeLeft(ask.deadline, now) })}
          </Chip>
        )}
      </div>
      {ask.origin !== undefined && (
        <div className="flex flex-col shrink-0" data-testid="ask-origin">
          <span className="text-subtle break-words">{ask.origin.id}</span>
          <span className="text-subtle break-words">{ask.origin.origin}</span>
        </div>
      )}
      <span className={`${theme.typography.strong} text-ink break-words shrink-0`}>
        {ask.question}
      </span>
      {!text && (
        <div className="flex flex-col min-h-[3rem] shrink">
          <div
            ref={list}
            className="flex flex-col min-h-[3rem] shrink overflow-y-auto"
            onScroll={more.track.onScroll}
            // The first layout is when the card learns its size, so the highlighted option is brought into view then too.
            onLayoutChange={(event) => {
              more.track.onLayoutChange(event);
              reveal();
            }}
          >
            {ask.options.map((option, index) => {
              const chosen = ui.chosen.includes(index);
              const marker = multiple
                ? chosen
                  ? settings.checkOn
                  : settings.checkOff
                : chosen
                  ? settings.radioOn
                  : settings.radioOff;
              const ring = index === ui.cursor ? "bg-selected" : "bg-surface";
              return (
                <div
                  key={option.label}
                  data-testid={`ask-option-${testIdKey(option.label)}`}
                  ref={(node) => {
                    options.current[index] = node;
                  }}
                  className={`flex flex-row items-start shrink-0 ${gap} px-2 ${ring} rounded-control ${
                    metrics.touch ? "py-row-1" : ""
                  }`}
                  onClick={press(() => asks.pick(index))}
                >
                  <span className={chosen ? "text-accent" : "text-subtle"}>{marker}</span>
                  <div className="flex flex-col flex-1 min-w-0">
                    <div className={`flex flex-row items-center ${gap}`}>
                      <span
                        className={`${theme.typography.strong} ${chosen ? "text-accent" : "text-ink"}`}
                      >
                        {option.label}
                      </span>
                      {ask.recommended.includes(option.label) && (
                        <Chip tone="bg-success-soft text-success">{settings.recommended}</Chip>
                      )}
                    </div>
                    {settings.showDescriptions && option.description !== null && (
                      <span className="text-subtle break-words">{option.description}</span>
                    )}
                  </div>
                  {index < 9 && <span className="text-subtle">{String(index + 1)}</span>}
                </div>
              );
            })}
          </div>
          {more.below && <MoreBelow />}
        </div>
      )}
      {typing && (
        <div
          className={`flex flex-col shrink-0 border border-border bg-raised px-2 rounded-control`}
          style={{ height: text ? "5rem" : "3rem" }}
        >
          <TextArea
            data-testid={"ask-answer"}
            ref={field}
            className={`h-full w-full ${fieldInk(ui.text)}`}
            placeholder={text ? settings.textPlaceholder : settings.otherPlaceholder}
            value={ui.text}
            onChange={(value) => asks.setText(value)}
            onKeyDown={onFieldKey}
          />
        </div>
      )}
      {settings.showKeys && <KeyHints hints={hints} inset={8} />}
      {ui.sending && <span className="text-subtle">{settings.sending}</span>}
      {ui.failure !== undefined && (
        <span className="text-danger">{`${settings.failed}: ${ui.failure}`}</span>
      )}
      <div className={`flex flex-row items-center justify-end shrink-0 ${gap}`}>
        {!text && (
          <div style={{ width: "1rem", height: "1rem" }}>
            <TextArea
              data-testid={"ask-keys"}
              ref={keys}
              className="h-full w-full text-ink caret-surface"
              onKeyDown={onChoiceKey}
            />
          </div>
        )}
        <div className="flex-1" />
        <Button
          testId="ask-skip"
          label={settings.skip}
          size={size}
          iconOnly={false}
          onPress={press(() => void asks.skip())}
        />
        <Button
          testId="ask-submit"
          label={settings.submit}
          size={size}
          variant="primary"
          iconOnly={false}
          onPress={press(() => void asks.submit())}
        />
      </div>
    </div>
  );
}
