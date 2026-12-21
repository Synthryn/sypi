import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Icon } from "../../ui/icon.tsx";
import { px } from "../../ui/space.ts";
import { useCellCorners } from "../../ui/rounded.tsx";
import { ChoiceMenu, type Choice } from "../../ui/choice-menu.tsx";
import { ValueBox } from "../settings/hairline.tsx";

/** The picker's reasoning-effort row: the title and hint, and the value as a box that opens a menu of the efforts. */
export function EffortRow({
  title,
  hint,
  value,
  options,
  onChange,
}: {
  readonly title: string;
  readonly hint: string;
  readonly value: string;
  readonly options: readonly Choice[];
  readonly onChange: (id: string) => void;
}): ReactElement {
  const { theme } = useEnvironment();
  const cells = useCellCorners();
  const box = (
    <div className="flex flex-row flex-1 items-center justify-between min-w-0">
      <span className="truncate min-w-0">{value}</span>
      <Icon name="chevronDown" className="text-subtle" />
    </div>
  );
  return (
    <div className="flex flex-row items-center justify-between" data-testid="models-effort">
      <div className="flex flex-col">
        <span className="text-ink">{title}</span>
        <span className={`text-subtle ${theme.typography.footnote}`}>{hint}</span>
      </div>
      <ChoiceMenu
        testId="models-effort-value"
        label={title}
        value={value}
        options={options}
        onChange={onChange}
        width="18ch"
      >
        {cells ? (
          <div
            className={`flex flex-col min-w-0 bg-overlay text-ink rounded-control ${px(1)} w-[18ch] shrink-0`}
          >
            {box}
          </div>
        ) : (
          <ValueBox
            frame="w-[18ch] shrink-0"
            bg="bg-overlay"
            className={`text-ink ${theme.typography.chrome}`}
          >
            {box}
          </ValueBox>
        )}
      </ChoiceMenu>
    </div>
  );
}
