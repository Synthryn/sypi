import type { ReactElement } from "react";
import { ListRow } from "../../ui/list.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { PASTE_OPTIONS, type PasteChoice } from "./paste-menu.ts";

/** The menu offered over a large paste: one row per choice, the Alt chord as its footnote; tap or press to pick. */
export function PasteMenu({
  selected,
  onPick,
}: {
  readonly selected: number;
  readonly onPick: (choice: PasteChoice) => void;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div
      className={`flex flex-col mb-1 bg-overlay ${theme.radius.card} ${theme.elevation.popover}`}
    >
      {PASTE_OPTIONS.map((option, index) => (
        <ListRow
          key={option.id}
          dense
          icon={option.icon}
          tabStop={false}
          title={option.title}
          accessory={<span className={theme.typography.footnote}>{option.detail}</span>}
          shortcut={`Alt+${option.key.toUpperCase()}`}
          selected={index === selected}
          onPress={() => onPick(option.id)}
        />
      ))}
    </div>
  );
}
