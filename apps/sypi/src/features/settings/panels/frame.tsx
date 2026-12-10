import { testIdKey } from "../../../ui/test-id.ts";
import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../../../theme/context.tsx";
import { Button } from "../../../ui/button.tsx";
import { useMetrics } from "../../../ui/metrics.ts";
import { px } from "../../../ui/space.ts";
import { Capped } from "../../../ui/rounded.tsx";
import { HintLine } from "../../hint-line.tsx";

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
  const { page } = useMetrics();
  return (
    <div className="flex flex-col flex-1 min-h-0">
      <span className={`${px(page)} ${theme.typography.headline} text-ink`}>{title}</span>
      <div className={`flex flex-col flex-1 min-h-0 ${px(page)}`}>{children}</div>
      {hint !== "" && (
        <div className={`flex flex-col ${px(page)}`}>
          <HintLine hints={hint} align="text-left" />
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
    <Capped
      data-testid={testId ?? `panel-row-${testIdKey(text)}`}
      fill={selected ? "bg-selected" : ""}
      radius="rounded-row"
      pad="px-2"
      capPad="px-0"
      className="flex flex-row gap-2"
      onClick={onClick}
    >
      {lead}
      <span className="flex-1 truncate text-ink">{text}</span>
      <span className={`shrink-0 ${theme.typography.footnote}`}>{note}</span>
    </Capped>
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
