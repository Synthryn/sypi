import type { ReactElement, ReactNode } from "react";
import { Button as Pressable } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";
import { useHighlightLift } from "./half-row.tsx";
import { Icon, IconSlot } from "./icon.tsx";
import { useRevealSelf } from "./reveal-on-select.ts";
import { Capped, LESS_ONE_CELL, useCellCorners } from "./rounded.tsx";
import { gap, px, py } from "./space.ts";
import { PRESSED } from "./surfaces.tsx";
import { testIdKey } from "./test-id.ts";
import { TONE_TEXT, type Tone } from "./tone.ts";

export interface ListProps {
  readonly box?: boolean;
  readonly label?: string;
  readonly className?: string;
  readonly testId?: string;
  readonly children: ReactNode;
}

/** A group of rows; `box` frames the group with a hairline card border. */
export function List({
  box = false,
  label,
  className = "",
  testId,
  children,
}: ListProps): ReactElement {
  return (
    <div
      role="list"
      {...(label === undefined ? {} : { "aria-label": label })}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`flex flex-col ${box ? "rounded-card border border-hair overflow-hidden" : ""} ${className}`}
    >
      {children}
    </div>
  );
}

/** A quiet section heading inside a `List`. */
export function ListHeading({
  className = "",
  flush = false,
  children,
}: {
  readonly className?: string;
  /** No blank row above: the heading sits right under what precedes it. */
  readonly flush?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div
      className={`${px(2)} ${flush ? "" : "pt-row-1"} ${theme.typography.caption} font-medium text-subtle ${className}`}
    >
      {children}
    </div>
  );
}

export interface ListItemProps {
  readonly icon?: IconId;
  readonly title?: ReactNode;
  readonly sub?: ReactNode;
  readonly end?: ReactNode;
  readonly shortcut?: string;
  readonly selected?: boolean;
  readonly tone?: Tone;
  readonly disabled?: boolean;
  readonly inset?: boolean;
  /** The row is two rows tall (`className` sets its height) and holds one line: its highlight rises half a row, centring the text. */
  readonly tall?: boolean;
  readonly role?: "listitem" | "menuitem" | "option";
  readonly onPress?: () => void;
  readonly onClick?: () => void;
  readonly testId?: string;
  readonly className?: string;
  readonly children?: ReactNode;
}

/**
 * Interactive or static list row with filled `bg-selected` highlight, `IconSlot`, trailing
 * accessory/shortcut, and automatic R6 scroll-into-view via `useRevealSelf`.
 */
export function ListItem({
  icon,
  title,
  sub,
  end,
  shortcut,
  selected = false,
  tone,
  disabled = false,
  inset = false,
  tall = false,
  role = "listitem",
  onPress,
  onClick,
  testId,
  className = "",
  children,
}: ListItemProps): ReactElement {
  const { theme } = useEnvironment();
  const self = useRevealSelf(selected);
  const cells = useCellCorners();
  const lift = useHighlightLift();
  const activate = onPress ?? onClick;
  const interactive = activate !== undefined && !disabled;

  const iconClass = tone !== undefined ? TONE_TEXT[tone] : selected ? "text-ink" : "text-subtle";
  const titleClass = tone !== undefined ? TONE_TEXT[tone] : "text-ink";
  const subClass = selected ? "text-ink" : "text-subtle";
  const subType = theme.typography.footnote.replace(/\btext-subtle\b/gu, "").trim();

  const body = (
    <div
      className={`flex flex-row ${tall ? "items-start" : "items-center"} w-full min-w-0 ${gap(1)}`}
    >
      {children ?? (
        <>
          {icon === undefined ? null : (
            <IconSlot top={sub !== undefined}>
              <Icon name={icon} className={iconClass} />
            </IconSlot>
          )}
          <div className="flex flex-col flex-1 min-w-0">
            {title === undefined ? null : (
              <span className={`truncate ${theme.typography.body} ${titleClass}`}>{title}</span>
            )}
            {sub === undefined ? null : (
              <span className={`truncate ${subType} ${subClass}`}>{sub}</span>
            )}
          </div>
        </>
      )}
      {end}
      {shortcut === undefined ? null : (
        <span className={`shrink-0 ${theme.typography.footnote}`}>{shortcut}</span>
      )}
    </div>
  );

  const pad = inset ? px(1) : px(2);
  const bg = selected ? "bg-selected text-ink" : interactive ? `hover:bg-mist ${PRESSED}` : "";
  const shape = inset ? "rounded-control" : "";
  const rowClasses = `flex flex-row ${tall ? `items-start ${lift}` : "items-center"} w-full min-w-0 ${shape} ${bg} ${disabled ? "text-subtle" : ""} ${className}`;
  const labelText = typeof title === "string" ? title : undefined;
  const resolvedTestId =
    testId ?? (labelText === undefined ? undefined : `list-item-${testIdKey(labelText)}`);

  const inner =
    cells && selected && sub === undefined ? (
      <Capped
        fill="bg-selected"
        radius=""
        pad={pad}
        capPad={LESS_ONE_CELL[pad] ?? pad}
        frame="flex-1 w-full"
        className="flex flex-row items-center"
      >
        {body}
      </Capped>
    ) : (
      <div
        className={`flex flex-row ${tall ? "items-start" : "items-center"} self-stretch w-full min-w-0 ${pad} ${py(0)}`}
      >
        {body}
      </div>
    );

  if (!interactive) {
    return (
      <div
        ref={self}
        role={role}
        {...(role === "option" ? { "aria-selected": selected } : {})}
        {...(resolvedTestId === undefined ? {} : { "data-testid": resolvedTestId })}
        data-selected={selected ? "true" : undefined}
        className={rowClasses}
      >
        {inner}
      </div>
    );
  }

  return (
    <Pressable
      ref={self}
      variant="quiet"
      size="sm"
      isDisabled={disabled}
      {...(labelText === undefined ? {} : { "aria-label": labelText })}
      {...(resolvedTestId === undefined ? {} : { "data-testid": resolvedTestId })}
      data-selected={selected ? "true" : undefined}
      onPress={activate}
      className={() => `${rowClasses} text-left`}
    >
      {inner}
    </Pressable>
  );
}
