import type { ReactElement, RefObject } from "react";
import { TextArea, type DirectHandle } from "sytui";
import type { AskEntity } from "../../state/entities.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useTranscriptLayout } from "../../ui/transcript-layout.ts";
import { fieldInk } from "../../ui/text-box.tsx";
import { parseHints } from "../key-hints.tsx";
import type { Asks } from "./model.ts";

interface KeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

const cap = "shrink-0 whitespace-pre";

/** The Zen question: plain lines in the transcript's column, a cursor before the option under it, Submit and Skip as small caps. */
export function ZenAsk({
  ask,
  asks,
  keys,
  field,
  typing,
  multiple,
  countdown,
  hints,
  onPress,
  onChoiceKey,
  onFieldKey,
}: {
  readonly ask: AskEntity;
  readonly asks: Asks;
  readonly keys: RefObject<DirectHandle | null>;
  readonly field: RefObject<DirectHandle | null>;
  readonly typing: boolean;
  readonly multiple: boolean;
  readonly countdown: string | undefined;
  readonly hints: string;
  readonly onPress: (run: () => void) => () => void;
  readonly onChoiceKey: (event: KeyEvent) => void;
  readonly onFieldKey: (event: KeyEvent) => void;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const settings = config.ask;
  const ui = useStore(asks.ui, (state) => state);
  const mark = (chosen: boolean): string =>
    multiple
      ? chosen
        ? settings.checkOn
        : settings.checkOff
      : chosen
        ? settings.radioOn
        : settings.radioOff;
  const cursor = `${theme.icons.user} `;
  const layout = useTranscriptLayout();
  return (
    // The conversation's column: the question reads as part of it, its mark at the column's edge.
    <div
      className={`flex flex-col shrink-0 w-full self-center ${theme.typography.body}`}
      style={{ maxWidth: `${layout.columnWidth}ch` }}
    >
      <div className="flex flex-row whitespace-pre">
        <span className="text-info">?</span>
        <span className="text-subtle">{` ${settings.title} `}</span>
        <span className="font-bold text-ink break-words">{ask.question}</span>
        <span className="text-warning">{`  ${settings.zenWaiting}`}</span>
        {countdown !== undefined && <span className="text-subtle">{`  \u00b7 ${countdown}`}</span>}
      </div>
      {ask.options.map((option, index) => {
        const chosen = ui.chosen.includes(index);
        const here = index === ui.cursor;
        return (
          <div
            key={option.label}
            data-testid={`ask-option-${option.label}`}
            className={`flex flex-row whitespace-pre ${here ? "text-accent" : "text-ink"}`}
            onClick={onPress(() => asks.pick(index))}
          >
            <span>{here ? `  ${cursor}` : "    "}</span>
            <span className={chosen ? "text-accent" : "text-subtle"}>{mark(chosen)}</span>
            <span>{` ${index + 1}. ${option.label}`}</span>
            {ask.recommended.includes(option.label) && (
              <span className="text-success whitespace-pre">{`  ${settings.recommended}`}</span>
            )}
            {settings.showDescriptions && option.description !== null && (
              <span className="text-subtle truncate whitespace-pre">{`  ${option.description}`}</span>
            )}
          </div>
        );
      })}
      {typing && (
        <div className="flex flex-row whitespace-pre text-ink">
          <span>{"    "}</span>
          {ask.mode !== "text" && (
            <>
              <span className="text-subtle">{mark(ui.text !== "")}</span>
              <span>{` ${settings.otherLabel}: `}</span>
            </>
          )}
          <div className="flex-1 min-w-0" style={{ height: "1rem" }}>
            <TextArea
              data-testid="ask-answer"
              ref={field}
              className={`h-full w-full ${fieldInk(ui.text)}`}
              placeholder={settings.otherPlaceholder}
              value={ui.text}
              onChange={(value) => asks.setText(value)}
              onKeyDown={onFieldKey}
            />
          </div>
        </div>
      )}
      {ui.sending && (
        <span className="text-subtle whitespace-pre">{`    ${settings.sending}`}</span>
      )}
      {ui.failure !== undefined && (
        <span className="text-danger whitespace-pre">{`    ${settings.failed}: ${ui.failure}`}</span>
      )}
      <div className="flex flex-row whitespace-pre">
        <span>{"    "}</span>
        <button
          data-testid="ask-submit"
          className={`${cap} bg-accent text-on-accent font-bold`}
          onClick={onPress(() => void asks.submit())}
        >
          {` ${settings.submit} `}
        </button>
        <span> </span>
        <button
          data-testid="ask-skip"
          className={`${cap} bg-raised text-ink`}
          onClick={onPress(() => void asks.skip())}
        >
          {` ${settings.skip} `}
        </button>
        <div style={{ width: "1rem", height: "1rem" }}>
          <TextArea
            data-testid="ask-keys"
            ref={keys}
            className="h-full w-full text-ink caret-surface"
            onKeyDown={onChoiceKey}
          />
        </div>
      </div>
      {settings.showKeys && (
        <span className="text-subtle whitespace-pre">
          {`    ${parseHints(hints)
            .map(([key, meaning]) => `${key} ${meaning}`.trim())
            .join("  ")}`}
        </span>
      )}
    </div>
  );
}
