import type { ReactElement } from "react";
import { TextArea } from "sytui";
import { useEnvironment } from "../../theme/context.tsx";

export type ButtonTone = "primary" | "secondary" | "danger";

const LOOKS: Readonly<Record<ButtonTone | "disabled", string>> = {
  primary: "bg-accent text-on-accent",
  secondary: "bg-raised text-ink",
  danger: "bg-danger-soft text-danger",
  disabled: "bg-raised text-subtle",
};

/** A button as wide as its label, in the look its tone names; a spent one is drawn quiet and inert. */
export function ViewButton({
  label,
  tone,
  disabled,
  onClick,
}: {
  readonly label: string;
  readonly tone: ButtonTone;
  readonly disabled: boolean;
  readonly onClick: () => void;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <button
      className={`px-3 shrink-0 ${theme.radius.control} ${LOOKS[disabled ? "disabled" : tone]}`}
      onClick={disabled ? () => undefined : onClick}
    >
      {label}
    </button>
  );
}

/** Up to this many options sit in one row beside the label; more are listed one per row. */
const INLINE_OPTIONS = 3;

/** A choice: a label with its options as selectable pills, or as full-width rows when there are many. */
export function ChoiceControl({
  label,
  options,
  selectedId,
  mark,
  disabled,
  onPick,
}: {
  readonly label: string;
  readonly options: readonly { readonly id: string; readonly label: string }[];
  readonly selectedId: string | null;
  /** Put before the label of the selected option. */
  readonly mark: string;
  readonly disabled: boolean;
  readonly onPick: (optionId: string) => void;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const inline = options.length <= INLINE_OPTIONS;
  const { gap } = theme.spacing[config.density];
  const pick = (option: { id: string; label: string }): ReactElement => {
    const chosen = option.id === selectedId;
    const look = chosen
      ? inline
        ? "bg-accent text-on-accent"
        : "bg-selected text-accent"
      : disabled
        ? "text-subtle"
        : "bg-raised text-ink";
    return (
      <button
        key={option.id}
        className={`px-2 ${inline ? "shrink-0" : "w-full"} ${theme.radius.control} ${look}`}
        onClick={disabled ? () => undefined : () => onPick(option.id)}
      >
        {chosen && mark !== "" ? (
          <div className="flex flex-row gap-1 justify-center">
            <span>{mark.trim()}</span>
            <span>{option.label}</span>
          </div>
        ) : (
          option.label
        )}
      </button>
    );
  };
  return inline ? (
    <div className={`flex flex-row flex-wrap items-center ${gap}`}>
      <span className="text-ink flex-1 min-w-0 break-words">{label}</span>
      {options.map(pick)}
    </div>
  ) : (
    <div className="flex flex-col">
      <span className={`${theme.typography.strong} text-ink`}>{label}</span>
      {options.map(pick)}
    </div>
  );
}

/** A labelled text field in a bordered box, with the button that sends it. */
export function InputControl({
  label,
  value,
  apply,
  disabled,
  onChange,
  onApply,
}: {
  readonly label: string;
  readonly value: string;
  readonly apply: string;
  readonly disabled: boolean;
  readonly onChange: (next: string) => void;
  readonly onApply: () => void;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const { gap } = theme.spacing[config.density];
  return (
    <div className="flex flex-col">
      <span className={`${theme.typography.chrome} text-subtle`}>{label}</span>
      <div className={`flex flex-row items-center ${gap}`}>
        <div
          className={`flex-1 min-w-0 border border-border bg-raised px-2 ${theme.radius.control}`}
          style={{ height: "3rem" }}
        >
          <TextArea
            className="h-full w-full text-ink"
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              if (!disabled) onApply();
            }}
            value={value}
            onChange={(next) => onChange(next.replaceAll("\n", ""))}
          />
        </div>
        <ViewButton label={apply} tone="secondary" disabled={disabled} onClick={onApply} />
      </div>
    </div>
  );
}
