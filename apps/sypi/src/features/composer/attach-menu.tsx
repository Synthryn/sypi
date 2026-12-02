import type { ReactElement } from "react";
import { ListRow } from "../../ui/list.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import type { IconId } from "../../theme/tokens.ts";

/** What the + button offers: a mention of a workspace file, or an image by its path. */
export type AttachChoice = "file" | "image";

export interface AttachOption {
  readonly id: AttachChoice;
  readonly title: string;
  readonly detail: string;
  readonly icon: IconId;
}

export const ATTACH_OPTIONS: readonly AttachOption[] = [
  { id: "file", title: "File or folder", detail: "@ mention", icon: "attach" },
  { id: "image", title: "Image", detail: "paste or drop its path", icon: "box" },
];

/** The menu over the composer opened by +: one row per choice; tap, or arrows and Enter, to pick. */
export function AttachMenu({
  options,
  selected,
  onPick,
}: {
  readonly options: readonly AttachOption[];
  readonly selected: number;
  readonly onPick: (choice: AttachChoice) => void;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div
      className={`flex flex-col mb-1 bg-overlay ${theme.radius.card} ${theme.elevation.popover}`}
    >
      {options.map((option, index) => (
        <ListRow
          key={option.id}
          dense
          icon={option.icon}
          tabStop={false}
          title={option.title}
          accessory={<span className={theme.typography.footnote}>{option.detail}</span>}
          selected={index === selected}
          onPress={() => onPick(option.id)}
        />
      ))}
    </div>
  );
}
