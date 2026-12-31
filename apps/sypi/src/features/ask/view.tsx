import { useCallback, useEffect, useRef, type ReactElement } from "react";
import { TextArea, type DirectHandle } from "@synthryn/sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { AskEntity } from "../../state/entities.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { Button } from "../../ui/button.tsx";
import { GrantButton } from "../../ui/grant-button.tsx";
import { DockActions, DockCard, DockHeader, useRoomy } from "../../ui/dock-card.tsx";
import { Chip } from "../../ui/surfaces.tsx";
import { MoreBelow, useMoreBelow } from "../../ui/more-below.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { revealIn } from "../extensions/reveal.ts";
import { KeyHints } from "../key-hints.tsx";
import { useGuard } from "../../ui/press-guard.ts";
import { PermissionCard } from "./permission.tsx";
import { AskOption } from "./option.tsx";
import { AskOrigin, AskWords, restHints, useAskGate } from "./words.tsx";
import { SettingChangeCard } from "./setting-card.tsx";
import { fill } from "../../text/template.ts";
import { useNarrow } from "../../shell/responsive.ts";
import { cardIsShort } from "../../shell/shell-classes.ts";
import {
  isDialog,
  describes,
  grants,
  cardLimit,
  askOptionId,
  sameQueue,
  selectAskQueue,
  timeLeft,
  type Asks,
  type KeyEvent,
} from "./model.ts";
import { CliAsk } from "./cli.tsx";
import { useTicker } from "../ticker.ts";
import { useAskMentions } from "./mentions.tsx";
import type { AppStore } from "../../state/app-state.ts";
import type { ComposerSources } from "../composer/sources.ts";
import { useUiMode } from "../../slots/slot.tsx";
import { FieldFrame, fieldInk } from "../../ui/text-box.tsx";
import { KeyCatcher } from "../key-catcher.tsx";
import { announce } from "../linear/announce.ts";
import { useCardRows } from "../../ui/card-rows.ts";

/**
 * The question card above the composer: the oldest question the model asked and is waiting on,
 * its options as radio or checkbox cards, a free-text field, and Submit and Skip.
 */
export function AskDock({
  client,
  asks,
  actions,
  app,
  sources,
}: {
  readonly client: ClientStore;
  readonly asks: Asks;
  readonly actions: ActionRegistry;
  readonly app: AppStore;
  readonly sources: ComposerSources;
}): ReactElement | null {
  const { current, queued } = useStore(client, selectAskQueue, sameQueue);
  return current === undefined ? null : (
    <PermissionOrAsk
      key={current.id}
      ask={current}
      queued={queued}
      asks={asks}
      actions={actions}
      app={app}
      sources={sources}
    />
  );
}

/** Rows the wrapped question and options of a narrow window take from the rest of the card. */
const WRAPPED_ROWS = 4;

/** A question the app itself asked for a package is a permission card, whatever its words say. */
function PermissionOrAsk(props: {
  readonly ask: AskEntity;
  readonly queued: number;
  readonly asks: Asks;
  readonly actions: ActionRegistry;
  readonly app: AppStore;
  readonly sources: ComposerSources;
}): ReactElement {
  return props.ask.change !== undefined ? (
    <SettingChangeCard ask={{ ...props.ask, change: props.ask.change }} asks={props.asks} />
  ) : props.ask.origin === undefined || isDialog(props.ask) ? (
    <AskCard {...props} />
  ) : (
    <PermissionCard ask={props.ask} origin={props.ask.origin} asks={props.asks} />
  );
}

function AskCard({
  ask,
  queued,
  asks,
  actions,
  app,
  sources,
}: {
  readonly ask: AskEntity;
  readonly queued: number;
  readonly asks: Asks;
  readonly actions: ActionRegistry;
  readonly app: AppStore;
  readonly sources: ComposerSources;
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
  // A timeout that answers nothing is not counted down: there is no answer to wait for.
  const counting =
    !ui.held &&
    ask.deadline !== null &&
    ask.timeoutAnswersNothing !== true &&
    settings.showCountdown;
  useTicker(counting, 1000);
  const now = Date.now();
  // A narrow card cuts the words, never the time.
  const beforeTime = settings.countdown.replace(/\s*\{time\}.*$/su, "");
  // The card never takes more than its share of the screen: the options scroll inside it.
  const screenRows = useCardRows();
  const limit = cardLimit(settings, screenRows);
  const narrow = useNarrow();
  const short = cardIsShort(screenRows - (narrow ? WRAPPED_ROWS : 1));
  const list = useRef<DirectHandle>(null);
  const gate = useAskGate(ask, asks, [short, narrow]);
  const minimal = useUiMode() === "minimal" && !text;
  // What an option allows is read with the question; those of the agent's own scroll beside it.
  const together = minimal || grants(ask);
  const more = useMoreBelow(true);
  const options = useRef<(DirectHandle | null)[]>([]);
  // The option under the cursor stays on screen while the list scrolls.
  const { cursor } = ui;
  const scroller = together ? gate.words.scroller : list;
  const reveal = useCallback((): void => {
    const row = options.current[cursor];
    if (row) revealIn(scroller.current, row);
  }, [cursor, scroller]);
  const revealed = useRef(cursor);
  useEffect(() => {
    // Read together they start at the top.
    if (together && revealed.current === cursor) return;
    revealed.current = cursor;
    reveal();
  }, [reveal, together, cursor]);

  // Until the guard passes the message box keeps the keys, and nothing here picks, sends or skips.
  const ready = useGuard(config.ask.permissionGuardMillis);
  // The card then takes the keys, and hands them back to the composer when it goes.
  useEffect(() => {
    if (ready) (text ? field : keys).current?.focus();
  }, [ready, text]);
  useEffect(
    () => () => {
      if (actions.get("composer.focus") !== undefined) void actions.run("composer.focus");
    },
    [actions],
  );
  const refocus = (): void => (text ? field : keys).current?.focus();

  const onKeyDown = (event: KeyEvent): void => {
    if (event.modifiers.length > 0) return;
    const handled = (run: () => void): void => {
      event.preventDefault();
      event.stopPropagation();
      if (ready) run();
    };
    if (event.key === "Escape") {
      handled(() => void asks.skip());
    } else if (event.key === "Enter") {
      handled(gate.submit);
    } else if (event.key === "Tab" && typing && !text) {
      handled(() => field.current?.focus());
    }
  };
  /** A number key names its row: linear mode, which shows no tick, says what it did. */
  const pickByNumber = (at: number): void => {
    const option = ask.options[at];
    if (option === undefined) return;
    asks.pick(at);
    if (!config.appearance.linear) return;
    const ticked = asks.ui.get().chosen.includes(at);
    const done = multiple ? (ticked ? "ticked" : "unticked") : "chosen";
    announce(`${at + 1}, ${option.label}: ${done}.`);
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
              : () => pickByNumber(digit);
    if (run === undefined) return onKeyDown(event);
    event.preventDefault();
    event.stopPropagation();
    if (ready) run();
  };
  const mentions = useAskMentions({
    app,
    sources,
    text: ui.text,
    setText: (value) => asks.setText(value),
  });
  const onFieldKey = (event: KeyEvent): void => {
    if (mentions.key(event)) return;
    if ((event.key === "Escape" || event.key === "Tab") && !text) {
      event.preventDefault();
      event.stopPropagation();
      keys.current?.focus();
      return;
    }
    onKeyDown(event);
  };

  const roomy = useRoomy();
  const hints = text
    ? settings.hintsText
    : multiple
      ? typing
        ? settings.hintsMultiple
        : settings.hintsDialogMultiple
      : typing
        ? settings.hintsSingle
        : settings.hintsDialogSingle;
  const asksAgain = ask.timeoutAnswersNothing === true;
  const press = (run: () => void) => () => {
    if (!ready) return;
    run();
    refocus();
  };

  // Air between the card's parts where the window has the rows for it.
  const apart = roomy ? "mb-row-1" : "";
  // Options of one height: one without a description must not read as a smaller kind of choice.
  const tall =
    !short && describes(ask, settings) && ask.options.some((o) => o.description !== null);
  if (minimal)
    return (
      <CliAsk
        ask={ask}
        asks={asks}
        keys={keys}
        field={field}
        ready={ready}
        gate={gate}
        typing={typing}
        multiple={multiple}
        onChoiceKey={onChoiceKey}
        onNumber={pickByNumber}
        row={(index, node) => void (options.current[index] = node)}
        onFieldKey={onFieldKey}
        completion={mentions.list}
        activeCompletion={mentions.active}
      />
    );
  const rows = ask.options.map((option, index) => (
    <AskOption
      key={option.label}
      ask={ask}
      index={index}
      chosen={ui.chosen.includes(index)}
      highlighted={index === ui.cursor}
      tall={tall}
      handle={(node) => {
        options.current[index] = node;
      }}
      onPress={press(() => asks.pick(index))}
    />
  ));
  return (
    <DockCard maxRows={limit} crowded={short}>
      {/* A phone's header holds the time left whole; the question under it says what the card is. */}
      <DockHeader
        icon="info"
        tone="info"
        title={narrow && counting ? "" : (short && ask.origin?.id) || settings.title}
      >
        {queued > 0 && <Chip text={fill(settings.queue, { count: queued })} />}
        {counting && ask.deadline !== null && (
          <Chip
            tone="warning"
            text={beforeTime}
            tail={fill(settings.countdown.slice(beforeTime.length), {
              time: timeLeft(ask.deadline, now),
            })}
          />
        )}
        {ui.held && <Chip text={settings.countdownStopped} />}
        {asksAgain && !narrow && <Chip text={settings.asksAgain} />}
      </DockHeader>
      <AskWords gate={gate} className={roomy ? "my-row-1" : ""}>
        {/* A phone has no room beside the title: the note keeps its whole sentence on lines of its own. */}
        {asksAgain && narrow && (
          <span className="text-subtle break-words shrink-0">{settings.asksAgain}</span>
        )}
        {!short && <AskOrigin ask={ask} />}
        <span className={`${theme.typography.strong} text-ink break-words shrink-0`}>
          {ask.question}
        </span>
        {short && <AskOrigin ask={ask} />}
        {together && !text && <div className="flex flex-col shrink-0">{rows}</div>}
      </AskWords>
      {!text && !together && (
        // The choices scroll before the question does.
        <div
          className={`flex flex-col ${short ? "min-h-[2rem]" : "min-h-[3rem]"} shrink-[100] ${apart}`}
        >
          <div
            ref={list}
            className={`flex flex-col ${short ? "min-h-[1rem]" : "min-h-[2rem]"} shrink overflow-y-auto`}
            onScroll={more.track.onScroll}
            // The first layout is when the card learns its size, so the highlighted option is brought into view then too.
            onLayoutChange={(event) => {
              more.track.onLayoutChange(event);
              reveal();
            }}
          >
            {rows}
          </div>
          <MoreBelow below={more.below} scroller={list} />
        </div>
      )}
      {typing && mentions.list}
      {typing && (
        <FieldFrame
          bordered={!short}
          fill="bg-raised"
          className={`flex flex-col shrink-0 ${apart}`}
          style={{ height: short ? (text ? "2rem" : "1rem") : text ? "5rem" : "3rem" }}
        >
          <TextArea
            data-testid={"ask-answer"}
            ref={field}
            className={() => `h-full w-full ${fieldInk(ui.text)}`}
            placeholder={text ? settings.textPlaceholder : settings.otherPlaceholder}
            value={ui.text}
            // What lands here during the guard was typed for something else: it joins no answer.
            onChange={(value) => {
              if (ready) asks.setText(value);
            }}
            onKeyDown={onFieldKey}
            {...(mentions.active === undefined ? {} : { "aria-activedescendant": mentions.active })}
          />
        </FieldFrame>
      )}
      {settings.showKeys && !short && (
        <KeyHints hints={gate.rest ? restHints(hints, config) : hints} inset={8} />
      )}
      {ui.sending && <span className="text-subtle">{settings.sending}</span>}
      {ui.failure !== undefined && (
        <span className="text-danger">{`${settings.failed}: ${ui.failure}`}</span>
      )}
      <DockActions>
        {!text && (
          <div className="mr-auto" style={{ width: "1rem", height: "1rem" }}>
            <KeyCatcher
              testId="ask-keys"
              role="listbox"
              label={ask.question}
              active={askOptionId(ask.id, ui.cursor)}
              multiselectable={multiple}
              catcherRef={keys}
              onKeyDown={onChoiceKey}
            />
          </div>
        )}
        <Button
          testId="ask-skip"
          label={settings.skip}
          iconOnly={false}
          onPress={press(() => void asks.skip())}
        />
        <GrantButton
          testId="ask-submit"
          rest={gate.rest}
          label={settings.submit}
          onPress={press(gate.submit)}
        />
      </DockActions>
    </DockCard>
  );
}
