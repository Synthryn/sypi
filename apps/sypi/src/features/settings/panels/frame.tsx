import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../../../theme/context.tsx";
import { KeyHints } from "../../key-hints.tsx";
import { Button } from "../../ui.tsx";

/** Title, body and key hints shared by the editor panels. */
export function PanelFrame({
  title,
  hint,
  children,
}: {
  readonly title: string;
  readonly hint: string;
  readonly children: ReactNode;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div className="flex flex-col flex-1 min-h-0">
      <span className={`px-2 ${theme.typography.title} ${theme.typography.strong} text-ink`}>
        {title}
      </span>
      <div className="flex flex-col flex-1 min-h-0">{children}</div>
      {hint !== "" && (
        <div className="px-2">
          <KeyHints hints={hint} />
        </div>
      )}
    </div>
  );
}

/** One selectable line: marker, a main text that takes the width, and a trailing note. */
export function PanelRow({
  selected,
  text,
  note,
  onClick,
}: {
  readonly selected: boolean;
  readonly text: string;
  readonly note: string;
  readonly onClick: () => void;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div
      className={`flex flex-row gap-2 px-2 ${selected ? "bg-selected" : ""} ${theme.radius.control}`}
      onClick={onClick}
    >
      <span className="text-accent">{selected ? theme.icons.prompt : " "}</span>
      <span className="flex-1 text-ink">{text}</span>
      <span className="text-subtle">{note}</span>
    </div>
  );
}

export function PanelButton({
  label,
  onClick,
}: {
  readonly label: string;
  readonly onClick: () => void;
}): ReactElement {
  return <Button onClick={onClick}>{label}</Button>;
}
