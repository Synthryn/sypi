import { testIdKey } from "../../../ui/test-id.ts";
import type { ReactElement, ReactNode } from "react";
import type { SypiConfig } from "../../../config/schema.ts";
import { useEnvironment } from "../../../theme/context.tsx";
import { formatChord } from "../../../ui/shortcut.ts";
import { Button } from "../../../ui/button.tsx";
import { useMetrics } from "../../../ui/metrics.ts";
import { px } from "../../../ui/space.ts";
import { HintLine } from "../../hint-line.tsx";

/** `hints` led by the save chord, so every page that stages changes says how to keep them. */
export function withSave(hints: string, config: SypiConfig): string {
  const { keySave, save } = config.settingsUi;
  if (hints === "" || keySave === "") return hints;
  return `${formatChord(keySave)} ${save.toLowerCase()}  ${hints}`;
}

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
  const { config, theme } = useEnvironment();
  const { page } = useMetrics();
  return (
    <div className="flex flex-col flex-1 min-h-0">
      <span className={`${px(page)} ${theme.typography.headline} text-ink`}>{title}</span>
      <div className={`flex flex-col flex-1 min-h-0 ${px(page)}`}>{children}</div>
      {hint !== "" && (
        <div className={`flex flex-col ${px(page)}`}>
          <HintLine hints={withSave(hint, config)} align="text-left" />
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
  lead,
  testId,
  onClick,
}: {
  readonly selected: boolean;
  /** `<area>-<thing>[-<key>]`; defaults to `panel-row-<text>`. */
  readonly testId?: string;
  /** Drawn before the text (a colour swatch). */
  readonly lead?: ReactNode;
  readonly text: string;
  readonly note: string;
  readonly onClick: () => void;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div
      data-testid={testId ?? `panel-row-${testIdKey(text)}`}
      onClick={onClick}
      className={`flex flex-row gap-2 ${selected ? "bg-selected" : ""} rounded-row px-2`}
    >
      {lead}
      <span className="flex-1 truncate text-ink">{text}</span>
      <span className={`shrink-0 ${theme.typography.footnote}`}>{note}</span>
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
  return <Button testId={`panel-button-${testIdKey(label)}`} label={label} onPress={onClick} />;
}
