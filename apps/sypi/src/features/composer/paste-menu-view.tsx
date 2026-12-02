import type { ReactElement } from "react";
import { ListRow } from "../../ui/list.tsx";
import { useNarrow } from "../../shell/responsive.ts";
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
  // A phone keyboard has no Alt: the chords are for a desktop.
  const narrow = useNarrow();
  return (
    <div
      data-testid="composer-paste-menu"
      className={`flex flex-col self-start max-w-full w-[44ch] mb-1 py-1 bg-overlay ${theme.radius.card} ${theme.elevation.popover}`}
    >
      {PASTE_OPTIONS.map((option, index) => (
        <ListRow
          key={option.id}
          dense
          icon={option.icon}
          tabStop={false}
          testId={`composer-paste-option-${option.id}`}
          title={option.title}
          accessory={<span className={theme.typography.footnote}>{option.detail}</span>}
          {...(narrow ? {} : { shortcut: `Alt+${option.key.toUpperCase()}` })}
          selected={index === selected}
          onPress={() => onPick(option.id)}
        />
      ))}
    </div>
  );
}
