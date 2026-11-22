import type { ReactElement, ReactNode } from "react";
import { TextArea } from "sytui";
import { useEnvironment } from "../../theme/context.tsx";

/** A button in the manager panels' shared look; `accent` marks the one that commits. */
export function Btn({
  label,
  onClick,
  accent = false,
  disabled = false,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly accent?: boolean;
  /** Drawn quiet and inert: pressing it does nothing. */
  readonly disabled?: boolean;
}): ReactElement {
  const { theme } = useEnvironment();
  const look = disabled
    ? "bg-raised text-subtle"
    : accent
      ? "bg-accent text-on-accent"
      : "bg-raised text-ink";
  return (
    <button
      className={`px-2 shrink-0 ${theme.radius.control} ${look}`}
      onClick={disabled ? () => undefined : onClick}
    >
      {label}
    </button>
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
  return (
    <div className="flex-1" style={{ height: "1rem" }}>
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

/** A raised card on the panel's background. */
export function Card({ children }: { readonly children: ReactNode }): ReactElement {
  const { config, theme } = useEnvironment();
  return (
    <div
      className={`flex flex-col bg-surface ${theme.radius.card} ${theme.spacing[config.density].padCard}`}
    >
      {children}
    </div>
  );
}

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
  return <span className={`${theme.typography.strong} text-accent`}>{children}</span>;
}

/** `text` with each `{name}` replaced by its value. */
export function fill(text: string, values: Readonly<Record<string, string | number>>): string {
  return text.replace(/\{(\w+)\}/gu, (whole, name: string) =>
    name in values ? String(values[name]) : whole,
  );
}
