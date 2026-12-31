import { formatChord } from "../../actions/chord-text.ts";
import { hintKey } from "../../actions/hint-keys.ts";
import { testIdKey } from "../../ui/test-id.ts";
import { useContext, useRef, type ReactElement, type RefCallback } from "react";
import { TextArea, type DirectHandle } from "@synthryn/sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { Reveal } from "../../ui/page-focus.ts";
import { ViewButton } from "./controls.tsx";

/** Ghostty on Linux keeps Ctrl+Enter for full screen, so Alt+Enter sends too. */
const sendKeys = (submitKey: string): readonly string[] =>
  submitKey === "ctrl+enter" ? [submitKey, "alt+enter"] : [submitKey];

/** Whether this key press sends the field: the key the setting names, with exactly its modifier. */
const sendsText = (
  submitKey: string,
  event: {
    readonly key: string;
    readonly shortcutKey?: string;
    readonly modifiers: readonly string[];
  },
): boolean => {
  const [modifier, key] = submitKey.split("+");
  return (
    (event.shortcutKey ?? event.key).toLowerCase() === key &&
    event.modifiers.length === 1 &&
    event.modifiers[0] === modifier
  );
};

/**
 * A package's multi-line text field: a bordered box of `rows` lines that scrolls inside, Enter
 * starts a new line, the chosen key sends it and Tab moves on.
 */
export function TextAreaControl({
  label,
  value,
  apply,
  rows,
  disabled,
  onChange,
  onApply,
  handle,
}: {
  readonly label: string;
  readonly value: string;
  readonly apply: string;
  readonly rows: number;
  readonly disabled: boolean;
  readonly onChange: (next: string) => void;
  readonly onApply: () => void;
  readonly handle?: RefCallback<DirectHandle>;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const { gap } = theme.spacing[config.density];
  const { submitKey, textAreaHint, textAreaMaxRows } = config.pluginViews;
  const reveal = useContext(Reveal);
  // The whole box is brought into view, not the one text row the caret is on.
  const box = useRef<DirectHandle>(null);
  const hint = textAreaHint.replaceAll(
    "{key}",
    formatChord(hintKey(sendKeys(submitKey)) ?? submitKey),
  );
  return (
    <div className="flex flex-col">
      <span className={theme.typography.footnote}>{label}</span>
      <div
        ref={box}
        className="flex flex-col bg-canvas rounded-field px-2 focus-within:ring-2 focus-within:ring-ring"
        style={{ height: `${Math.min(rows, textAreaMaxRows) + 2}rem` }}
      >
        <TextArea
          data-testid={`plugin-textarea-${testIdKey(label)}`}
          {...(handle === undefined ? {} : { ref: handle })}
          className={() => "h-full w-full text-ink"}
          onFocus={(event) => reveal(box.current ?? event.target)}
          onKeyDown={(event) => {
            if (!sendKeys(submitKey).some((chord) => sendsText(chord, event))) return;
            event.preventDefault();
            if (!disabled) onApply();
          }}
          value={value}
          onChange={onChange}
        />
      </div>
      <div className={`flex flex-row items-center ${gap}`}>
        <ViewButton
          label={apply}
          icon="send"
          named
          tone="secondary"
          disabled={disabled}
          onClick={onApply}
        />
        {submitKey !== "never" && hint !== "" && (
          <span className={theme.typography.footnote}>{hint}</span>
        )}
      </div>
    </div>
  );
}
