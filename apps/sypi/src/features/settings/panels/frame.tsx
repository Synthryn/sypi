import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../../../theme/context.tsx";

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
      {hint !== "" && <span className="px-2 text-subtle">{hint}</span>}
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
    <div className={`flex flex-row gap-2 px-2 ${selected ? "bg-raised" : ""}`} onClick={onClick}>
      <span className="text-accent">{selected ? theme.icons.prompt : " "}</span>
      <span className={`flex-1 ${selected ? "text-accent" : "text-ink"}`}>{text}</span>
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
  const { theme } = useEnvironment();
  return (
    <button className={`px-2 bg-raised text-ink ${theme.radius.control}`} onClick={onClick}>
      {label}
    </button>
  );
}
