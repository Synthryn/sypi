import type { ReactElement } from "react";
import { ListRow } from "../../ui/list.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import type { IconId } from "../../theme/tokens.ts";
import { Rounded } from "../../ui/rounded.tsx";

/** What the + button offers: clipboard image paste, image path selection, or a workspace file mention. */
export type AttachChoice = "paste-image" | "image" | "file";

export interface AttachOption {
  readonly id: AttachChoice;
  readonly title: string;
  readonly detail: string;
  readonly icon: IconId;
}

export const ATTACH_OPTIONS: readonly AttachOption[] = [
  { id: "paste-image", title: "Paste image", detail: "from clipboard", icon: "copy" },
  { id: "image", title: "Select image", detail: "paste or drop its path", icon: "image" },
  { id: "file", title: "File or folder", detail: "@ mention", icon: "workspace" },
];

/** The menu over the composer opened by +: one row per choice; tap, or arrows and Enter, to pick. */
export function AttachMenu({
  options,
  selected,
  onPick,
  onHover,
}: {
  readonly options: readonly AttachOption[];
  readonly selected: number;
  readonly onPick: (choice: AttachChoice) => void;
  /** The pointer moved onto a row: it becomes the selected one, so arrows and pointer share one highlight. */
  readonly onHover: (index: number) => void;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <Rounded
      fill="bg-overlay"
      radius="rounded-card"
      pad=""
      cellPad=""
      frame="mb-1 self-start"
      className="flex flex-col"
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
          onHover={() => onHover(index)}
          onPress={() => onPick(option.id)}
        />
      ))}
    </Rounded>
  );
}
