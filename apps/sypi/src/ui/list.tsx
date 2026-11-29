import type { ReactElement, ReactNode } from "react";
import {
  Button as Pressable,
  Group,
  Input,
  SearchField as Field,
  ToggleButton,
  ToggleButtonGroup,
  type KeyboardEvent,
} from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";
import { Icon } from "./icon.tsx";
import { useMetrics } from "./metrics.ts";
import { gap, px } from "./space.ts";

/**
 * One row of a list or menu: an icon in a column of its own (so titles align), a title with an
 * optional subtitle, an accessory (a chip, a check) and the shortcut as a footnote at the end.
 */
export function ListRow({
  title,
  subtitle,
  icon,
  leading,
  accessory,
  shortcut,
  selected = false,
  dense = false,
  tabStop = true,
  disabled = false,
  onPress,
}: {
  readonly title: string;
  readonly subtitle?: string;
  readonly icon?: IconId;
  /** Drawn in the icon column instead of `icon`, for a glyph the person's settings chose. */
  readonly leading?: ReactNode;
  readonly accessory?: ReactNode;
  readonly shortcut?: string;
  readonly selected?: boolean;
  /** One row tall where the window allows (a long list in a sidebar); touch windows keep the full target. */
  readonly dense?: boolean;
  /** Whether Tab stops here; false for rows a list steers with the arrow keys. */
  readonly tabStop?: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}): ReactElement {
  const { theme } = useEnvironment();
  const metrics = useMetrics();
  return (
    <Pressable
      aria-label={title}
      variant="quiet"
      size={dense && !metrics.touch ? "sm" : metrics.button}
      isDisabled={disabled}
      excludeFromTabOrder={!tabStop}
      onPress={onPress}
      className={({ defaultClassName }) =>
        `${defaultClassName} w-full ${selected ? "bg-selected" : ""} ${px(2)}`
      }
    >
      <div className={`flex flex-row items-center w-full min-w-0 ${gap(2)}`}>
        <div
          className={`flex flex-row min-w-[2ch] shrink-0 justify-center text-subtle ${subtitle === undefined ? "" : "self-start"}`}
        >
          {leading ?? (icon === undefined ? null : <Icon name={icon} />)}
        </div>
        <div className="flex flex-col flex-1 min-w-0">
          <span className={`truncate text-ink ${theme.typography.body}`}>{title}</span>
          {subtitle === undefined ? null : (
            <span className={`truncate ${theme.typography.footnote}`}>{subtitle}</span>
          )}
        </div>
        {accessory}
        {shortcut === undefined ? null : (
          <span className={`shrink-0 ${theme.typography.footnote}`}>{shortcut}</span>
        )}
      </div>
    </Pressable>
  );
}

/** A search box: a search icon, the field, and the clear button SyTUI adds while there is text. */
export function SearchField({
  value,
  onChange,
  onSubmit,
  label,
  placeholder,
  autoFocus,
  onKeyDown,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit?: (value: string) => void;
  /** The accessible name. */
  readonly label: string;
  readonly placeholder?: string;
  readonly autoFocus?: boolean;
  /** Sees every key before the field does (Esc to close a sheet instead of clearing the text). */
  readonly onKeyDown?: (event: KeyboardEvent) => void;
}): ReactElement {
  return (
    <Field
      aria-label={label}
      value={value}
      onChange={onChange}
      {...(onSubmit === undefined ? {} : { onSubmit })}
      autoFocus={autoFocus === true}
      {...(onKeyDown === undefined ? {} : { onKeyDown })}
      className="flex flex-col w-full"
    >
      <Group>
        <Icon name="search" className="text-subtle" />
        <Input {...(placeholder === undefined ? {} : { placeholder })} />
      </Group>
    </Field>
  );
}

export interface Segment {
  readonly id: string;
  readonly label: string;
  readonly icon?: IconId;
}

/** A few exclusive choices side by side; the chosen one is filled. One is always chosen. */
export function Segmented({
  segments,
  value,
  onChange,
  label,
}: {
  readonly segments: readonly Segment[];
  readonly value: string;
  readonly onChange: (id: string) => void;
  readonly label: string;
}): ReactElement {
  const { theme } = useEnvironment();
  const metrics = useMetrics();
  return (
    <ToggleButtonGroup
      aria-label={label}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[value]}
      onSelectionChange={(keys) => {
        const next = [...keys][0];
        if (next !== undefined) onChange(next);
      }}
      className={`flex flex-row shrink-0 bg-surface ${theme.radius.control}`}
    >
      {segments.map((segment) => (
        <ToggleButton
          key={segment.id}
          id={segment.id}
          aria-label={segment.label}
          className={`flex flex-row items-center justify-center ${gap(1)} ${px(2)} min-w-[${metrics.minColumns}ch] ${metrics.buttonRows > 1 ? "py-[16px]" : ""} ${theme.radius.control} text-ink data-[selected]:bg-accent data-[selected]:text-on-accent data-[hovered]:bg-raised data-[focus-visible]:ring-2 data-[focus-visible]:ring-ring`}
        >
          {segment.icon === undefined ? null : <Icon name={segment.icon} />}
          <span>{segment.label}</span>
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}
