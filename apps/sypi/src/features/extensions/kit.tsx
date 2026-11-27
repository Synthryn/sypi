import type { ReactElement, ReactNode } from "react";
import { TextArea } from "sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { Button, Card } from "../ui.tsx";

/** A button in the manager panels' shared look; `accent` marks the one that commits. */
export function Btn({
  label,
  onClick,
  accent = false,
  disabled = false,
  autoFocus = false,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly accent?: boolean;
  /** Drawn quiet and inert: pressing it does nothing. */
  readonly disabled?: boolean;
  /** Takes the focus when it appears. */
  readonly autoFocus?: boolean;
}): ReactElement {
  return (
    <Button
      kind={accent ? "primary" : "secondary"}
      disabled={disabled}
      autoFocus={autoFocus}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

/** A one-line text field: line breaks are dropped, so Enter never adds one. */
export function Field({
  value,
  onChange,
  placeholder,
  autoFocus = false,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder: string;
  readonly autoFocus?: boolean;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div
      className={`flex-1 px-2 bg-raised focus-within:ring-2 focus-within:ring-accent ${theme.radius.control}`}
      style={{ height: "1rem" }}
    >
      <TextArea
        autoFocus={autoFocus}
        className="h-full w-full text-ink"
        placeholder={placeholder}
        value={value}
        onChange={(next) => onChange(next.replaceAll("\n", ""))}
      />
    </div>
  );
}

export { Card };

/** A row of buttons or inline parts. */
export function Row({ children }: { readonly children: ReactNode }): ReactElement {
  const { config, theme } = useEnvironment();
  return (
    <div className={`flex flex-row flex-wrap items-center ${theme.spacing[config.density].gap}`}>
      {children}
    </div>
  );
}

export function Heading({ children }: { readonly children: ReactNode }): ReactElement {
  const { theme } = useEnvironment();
  return <span className={`${theme.typography.strong} text-ink`}>{children}</span>;
}

/** `text` with each `{name}` replaced by its value. */
export function fill(text: string, values: Readonly<Record<string, string | number>>): string {
  return text.replace(/\{(\w+)\}/gu, (whole, name: string) =>
    name in values ? String(values[name]) : whole,
  );
}
