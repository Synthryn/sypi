import { useEffect, useRef, type ReactElement } from "react";
import { Input, type DirectHandle } from "@synthryn/sytui";
import { useNarrow } from "../../shell/responsive.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { useBarRule } from "../../ui/bar-rule.tsx";
import { matchesChord } from "../composer/model.ts";
import { useReplyView } from "../transcript/prose-look.ts";
import type { Finder, FindState, Toggle } from "./finder.ts";
import { fill } from "../../text/template.ts";
import { FieldFrame, fieldInk } from "../../ui/text-box.tsx";
import { useSearchHeight } from "../../ui/search-rows.ts";

/** The text beside the field: where the current match sits, or why there is none. */
function countText(
  state: FindState,
  words: { counter: string; capped: string; none: string; invalid: string; slow: string },
): string {
  if (state.status === "found") {
    return fill(state.capped ? words.capped : words.counter, {
      at: state.at + 1,
      total: state.total,
    });
  }
  return state.status === "idle" ? "" : words[state.status];
}

/** Tells the finder how replies are drawn, while the bar is open. */
function ReplyView({ finder }: { readonly finder: Finder }): null {
  const view = useReplyView();
  useEffect(() => finder.setView(view), [finder, view]);
  return null;
}

export function FindBar({ finder }: { readonly finder: Finder }): ReactElement | null {
  const { theme, config } = useEnvironment();
  const state = useStore(finder.state, (value) => value);
  const field = useRef<DirectHandle>(null);
  const narrow = useNarrow();
  const rule = useBarRule("bottom");
  const fieldHeight = useSearchHeight();
  useEffect(() => field.current?.focus(), [state.focus, state.open]);
  if (!state.open) return null;
  const words = config.find;
  const bad = state.status !== "idle" && state.status !== "found";
  const flip = (which: Toggle): void => {
    finder.toggle(which);
    field.current?.focus();
  };
  const go = (direction: -1 | 1): void => {
    void finder.step(direction);
    field.current?.focus();
  };
  const entry = (
    <Input
      ref={field}
      data-testid="find-input"
      aria-label={words.placeholder}
      className={() => `flex-1 min-w-0 ${fieldInk(state.query.text)}`}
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
  const input = (
    <FieldFrame
      fill="bg-canvas"
      bordered
      className={`flex flex-row items-center flex-1 min-w-0 gap-1 ${fieldHeight}`}
    >
      {entry}
    </FieldFrame>
  );
  const toggle = (label: string, on: boolean, which: Toggle): ReactElement => (
    <Button
      label={label}
      variant={on ? "primary" : "quiet"}
      size="compact"
      iconOnly={false}
      tabStop={false}
      onPress={() => flip(which)}
    />
  );
  const step = (label: string, direction: -1 | 1): ReactElement => (
    <Button
      label={label}
      variant="quiet"
      size="compact"
      iconOnly={false}
      tabStop={false}
      onPress={() => go(direction)}
    />
  );
  const options = (
    <>
      <ReplyView finder={finder} />
      <span className={`shrink-0 ${bad ? "text-danger" : "text-subtle"}`}>
        {countText(state, words)}
      </span>
      {toggle(words.caseLabel, state.query.caseSensitive, "caseSensitive")}
      {toggle(words.regexLabel, state.query.regex, "regex")}
      {toggle(words.wordLabel, state.query.wholeWord, "wholeWord")}
      {step(words.previousLabel, -1)}
      {step(words.nextLabel, 1)}
    </>
  );
  const closer = (
    <Button
      label={words.closeLabel}
      variant="quiet"
      size="compact"
      iconOnly={false}
      tabStop={false}
      onPress={() => finder.close(config.find.restoreOnClose)}
    />
  );
  const body = theme.typography.body;
  // A narrow window gives the field a row of its own: beside seven controls it would shrink to nothing.
  if (narrow) {
    return (
      <div className={`flex flex-col ${body} bg-raised rounded-control px-2 mx-2`}>
        <div className="flex flex-row items-center gap-1">
          {input}
          {closer}
        </div>
        <div className="flex flex-row items-center gap-1">{options}</div>
      </div>
    );
  }
  return (
    <div
      className={`flex flex-row items-center gap-2 px-2 shrink-0 bg-surface ${rule.frame} ${body}`}
    >
      {input}
      {options}
      {closer}
      {rule.rule}
    </div>
  );
}
