import type { ReactElement } from "react";
import { useUiMode } from "../../slots/slot.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { Icon } from "../../ui/icon.tsx";
import { px } from "../../ui/space.ts";
import { Capped, Rounded, useCellCorners } from "../../ui/rounded.tsx";
import { FIELD_ROWS, Hairline } from "../settings/hairline.tsx";

/** The picker's reasoning-effort row: the title and hint, and the value as a box that moves to the next effort when pressed. */
export function EffortRow({
  title,
  hint,
  value,
  onPress,
}: {
  readonly title: string;
  readonly hint: string;
  readonly value: string;
  readonly onPress: () => void;
}): ReactElement {
  const { theme } = useEnvironment();
  const cells = useCellCorners();
  const full = useUiMode() === "full";
  const box = (
    <div className="flex flex-row flex-1 items-center justify-between min-w-0">
      <span className="truncate min-w-0">{value}</span>
      <Icon name="chevronDown" className="text-subtle" />
    </div>
  );
  return (
    <div
      className={`flex flex-row items-center justify-between ${full ? "px-0" : "px-2"}`}
      data-testid="models-effort"
    >
      <div className="flex flex-col">
        <span className="text-ink">{title}</span>
        <span className={`text-subtle ${theme.typography.footnote}`}>{hint}</span>
      </div>
      {cells ? (
        <Capped
          fill="bg-overlay text-ink"
          radius="rounded-control"
          pad={px(1)}
          capPad={px(1)}
          frame="w-[18ch] shrink-0"
          className="flex flex-col min-w-0"
          data-testid="models-effort-value"
          onClick={onPress}
        >
          {box}
        </Capped>
      ) : (
        <Hairline frame="w-[18ch] shrink-0">
          <Rounded
            fill="bg-overlay text-ink"
            radius="rounded-control"
            style={{ height: `${FIELD_ROWS.value}rem` }}
            pad={px(1)}
            cellPad={px(1)}
            frame="w-full"
            className={`flex flex-col justify-center min-w-0 ${theme.typography.chrome}`}
            data-testid="models-effort-value"
            onClick={onPress}
          >
            {box}
          </Rounded>
        </Hairline>
      )}
    </div>
  );
}
