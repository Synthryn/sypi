import type { ReactElement } from "react";
import { IconButton } from "../../ui/button.tsx";
import { ListRow } from "../../ui/list.tsx";
import { FloatingSurface } from "../../ui/menu.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import type { IconId } from "../../theme/tokens.ts";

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

/** The menu over the composer opened by +: one row per choice; tap, or arrows and Enter, to pick. The close button is the way out by tap.  */
export function AttachMenu({
  options,
  selected,
  onPick,
  onHover,
  onClose,
}: {
  readonly options: readonly AttachOption[];
  readonly selected: number;
  readonly onPick: (choice: AttachChoice) => void;
  /** The pointer moved onto a row: it becomes the selected one, so arrows and pointer share one highlight. */
  readonly onHover: (index: number) => void;
  readonly onClose: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  return (
    <FloatingSurface className="self-start max-w-full min-w-0">
      <div className="flex flex-row justify-end">
        <IconButton
          icon="close"
          variant="close"
          size="compact"
          label={config.responsive.closeLabel}
          testId="attach-close"
          tabStop={false}
          onPress={onClose}
        />
      </div>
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
    </FloatingSurface>
  );
}
