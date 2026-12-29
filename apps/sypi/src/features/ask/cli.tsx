import type { ReactElement, ReactNode, RefObject } from "react";
import { TextArea, type DirectHandle } from "@synthryn/sytui";
import type { AskEntity } from "../../state/entities.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { FieldFrame, fieldInk } from "../../ui/text-box.tsx";
import { useStore } from "../../state/store.ts";
import type { Asks, KeyEvent } from "./model.ts";
import { KeyCatcher } from "../key-catcher.tsx";

/** The minimal question: a plain list in the transcript's column, one answer key before each option. */
export function CliAsk({
  ask,
  asks,
  keys,
  field,
  ready,
  typing,
  multiple,
  onChoiceKey,
  onFieldKey,
  completion,
}: {
  readonly ask: AskEntity;
  readonly asks: Asks;
  readonly keys: RefObject<DirectHandle | null>;
  readonly field: RefObject<DirectHandle | null>;
  /** False while the card is too new to be answered. */
  readonly ready: boolean;
  readonly typing: boolean;
  readonly multiple: boolean;
  readonly onChoiceKey: (event: KeyEvent) => void;
  readonly onFieldKey: (event: KeyEvent) => void;
  /** The `@` file rows for the field, drawn above it. */
  readonly completion: ReactNode;
}): ReactElement {
  const { config } = useEnvironment();
  const settings = config.ask;
  const ui = useStore(asks.ui, (state) => state);
  const answer = (event: KeyEvent): void => {
    const digit = /^[1-9]$/u.test(event.key) ? Number(event.key) - 1 : undefined;
    if (digit === undefined || digit >= ask.options.length || event.modifiers.join() !== "alt")
      return onChoiceKey(event);
    event.preventDefault();
    event.stopPropagation();
    if (!ready) return;
    asks.pick(digit);
    if (!multiple) void asks.submit();
  };
  return (
    <div className="flex flex-col shrink-0 bg-raised">
      <div className="flex flex-row gap-1 shrink-0">
        <span className="text-info font-bold">?</span>
        <span className="font-bold text-ink break-words">{ask.question}</span>
      </div>
      {ask.options.map((option, index) => (
        <div key={option.label} className="flex flex-row gap-1 shrink-0">
          <span className={"text-primary"}>
            {fill(settings.cliChord, { n: String(index + 1) })}
          </span>
          <span className="text-ink break-words">
            {settings.showDescriptions && option.description !== null
              ? `${option.label} \u00b7 ${option.description}`
              : option.label}
          </span>
        </div>
      ))}
      {typing && completion}
      {typing && (
        <FieldFrame
          bordered
          fill="bg-raised"
          className="flex flex-col shrink-0"
          style={{ height: "3rem" }}
        >
          <TextArea
            data-testid="ask-answer"
            ref={field}
            className={() => `h-full w-full ${fieldInk(ui.text)}`}
            placeholder={settings.otherPlaceholder}
            value={ui.text}
            onChange={(value) => {
              if (ready) asks.setText(value);
            }}
            onKeyDown={onFieldKey}
          />
        </FieldFrame>
      )}
      <span className="text-subtle">{settings.cliSkip}</span>
      <div style={{ width: "1rem", height: "1rem" }}>
        <KeyCatcher testId="ask-keys" catcherRef={keys} onKeyDown={answer} />
      </div>
    </div>
  );
}
