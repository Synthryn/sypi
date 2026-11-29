import { useEffect, useRef, type ReactElement } from "react";
import { Input, type DirectHandle } from "sytui";
import { useNarrow } from "../../shell/responsive.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { matchesChord } from "../composer/model.ts";
import { fill } from "../todos/model.ts";
import type { Finder, FindState, Toggle } from "./finder.ts";

/** The text beside the field: where the current match sits, or why there is none. */
export function countText(
  state: FindState,
  words: { counter: string; capped: string; none: string; invalid: string },
): string {
  if (state.status === "found") {
    return fill(state.capped ? words.capped : words.counter, {
      at: state.at + 1,
      total: state.total,
    });
  }
  return state.status === "none" ? words.none : state.status === "invalid" ? words.invalid : "";
}

function Switch({
  label,
  on,
  onPress,
}: {
  readonly label: string;
  readonly on: boolean;
  readonly onPress: () => void;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <button
      tabIndex={-1}
      aria-pressed={on}
      className={`px-[1ch] shrink-0 ${theme.radius.control} ${on ? "bg-accent text-on-accent" : "text-subtle"}`}
      onClick={onPress}
    >
      {label}
    </button>
  );
}

/** The slim bar over the transcript: field, count, match options, previous, next and close. */
export function FindBar({ finder }: { readonly finder: Finder }): ReactElement | null {
  const { theme, config } = useEnvironment();
  const state = useStore(finder.state, (value) => value);
  const field = useRef<DirectHandle>(null);
  const narrow = useNarrow();
  useEffect(() => field.current?.focus(), [state.focus, state.open]);
  if (!state.open) return null;
  const words = config.find;
  const bad = state.status === "none" || state.status === "invalid";
  const flip = (which: Toggle): void => {
    finder.toggle(which);
    field.current?.focus();
  };
  const go = (direction: -1 | 1): void => {
    void finder.step(direction);
    field.current?.focus();
  };
  const input = (
    <Input
      ref={field}
      aria-label={words.placeholder}
      className="flex-1 min-w-0 text-ink"
      placeholder={words.placeholder}
      value={state.query.text}
      onChange={(text) => finder.setText(text)}
      onKeyDown={(event) => {
        const consume = (): void => {
          event.preventDefault();
          event.stopPropagation();
        };
        const plain = event.modifiers.length === 0;
        if (event.key === "Escape") {
          consume();
          finder.close(config.find.restoreOnClose);
        } else if (event.key === "Enter") {
          consume();
          go(event.modifiers.includes("shift") ? -1 : 1);
        } else if (plain && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
          consume();
          go(event.key === "ArrowDown" ? 1 : -1);
        } else if (matchesChord(event, config.keys.find)) {
          // The field would take the key as a cursor move.
          consume();
        } else if (matchesChord(event, words.caseKey)) {
          consume();
          finder.toggle("caseSensitive");
        } else if (matchesChord(event, words.regexKey)) {
          consume();
          finder.toggle("regex");
        } else if (matchesChord(event, words.wordKey)) {
          consume();
          finder.toggle("wholeWord");
        }
      }}
    />
  );
  const options = (
    <>
      <span className={`shrink-0 ${bad ? "text-danger" : "text-subtle"}`}>
        {countText(state, words)}
      </span>
      <Switch
        label={words.caseLabel}
        on={state.query.caseSensitive}
        onPress={() => flip("caseSensitive")}
      />
      <Switch label={words.regexLabel} on={state.query.regex} onPress={() => flip("regex")} />
      <Switch
        label={words.wordLabel}
        on={state.query.wholeWord}
        onPress={() => flip("wholeWord")}
      />
      <button tabIndex={-1} className="px-[1ch] shrink-0 text-ink" onClick={() => go(-1)}>
        {words.previousLabel}
      </button>
      <button tabIndex={-1} className="px-[1ch] shrink-0 text-ink" onClick={() => go(1)}>
        {words.nextLabel}
      </button>
    </>
  );
  const closer = (
    <button
      tabIndex={-1}
      className="px-[1ch] shrink-0 text-subtle"
      onClick={() => finder.close(config.find.restoreOnClose)}
    >
      {words.closeLabel}
    </button>
  );
  const box = `px-[1ch] mx-[1ch] bg-raised ${theme.radius.control} ${theme.typography.body}`;
  // A narrow window gives the field a row of its own: beside seven controls it would shrink to nothing.
  if (narrow) {
    return (
      <div className={`flex flex-col ${box}`}>
        <div className="flex flex-row items-center gap-[1ch]">
          {input}
          {closer}
        </div>
        <div className="flex flex-row items-center gap-[1ch]">{options}</div>
      </div>
    );
  }
  return (
    <div className={`flex flex-row items-center gap-[2ch] ${box}`}>
      {input}
      {options}
      {closer}
    </div>
  );
}
