import type { ReactElement, ReactNode } from "react";
import { Button as Pressable } from "@synthryn/sytui";
import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";
import { Icon, IconSlot } from "./icon.tsx";
import { useRevealSelf } from "./reveal-on-select.ts";
import { gap, px, py } from "./space.ts";
import { PRESSED, ROW_FOCUS } from "./surfaces.tsx";
import { testIdKey } from "./test-id.ts";
import { TONE_TEXT, type Tone } from "./tone.ts";

interface ListProps {
  readonly box?: boolean;
  readonly divided?: boolean;
  readonly label?: string;
  readonly className?: string;
  readonly testId?: string;
  readonly children: ReactNode;
}

export function List({
  box = false,
  divided = false,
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
      className={`flex flex-col ${box ? "rounded-card border border-hair overflow-hidden" : ""} ${divided ? "divide-y divide-hair" : ""} ${className}`}
    >
      {children}
    </div>
  );
}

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

interface ListItemProps {
  readonly icon?: IconId;
  readonly title?: ReactNode;
  readonly sub?: ReactNode;
  readonly end?: ReactNode;
  readonly shortcut?: string;
  readonly selected?: boolean;
  readonly tone?: Tone;
  readonly disabled?: boolean;
  readonly inset?: boolean;
  readonly role?: "listitem" | "menuitem" | "option";
  readonly onPress?: () => void;
  readonly onClick?: () => void;
  readonly testId?: string;
  readonly className?: string;
  readonly children?: ReactNode;
}

/** The focus states of the kit's button, without its sizes and fills. */
const focusClasses = (classes: string): string =>
  classes
    .split(" ")
    .filter((name) => name.startsWith("data-[focus"))
    .join(" ");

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
  role = "listitem",
  onPress,
  onClick,
  testId,
  className = "",
  children,
}: ListItemProps): ReactElement {
  const { theme } = useEnvironment();
  const self = useRevealSelf(selected);
  const activate = onPress ?? onClick;
  const interactive = activate !== undefined && !disabled;

  const iconClass = tone !== undefined ? TONE_TEXT[tone] : selected ? "text-ink" : "text-subtle";
  const titleClass = tone !== undefined ? TONE_TEXT[tone] : "text-ink";
  const subClass = selected ? "text-ink" : "text-subtle";
  const subType = theme.typography.footnote.replace(/\btext-subtle\b/gu, "").trim();

  const body = (
    <div className={`flex flex-row items-center w-full min-w-0 ${gap(1)}`}>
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
  const rowClasses = `flex flex-row items-center w-full min-w-0 ${shape} ${bg} ${disabled ? "text-subtle" : ""} ${className}`;
  const labelText = typeof title === "string" ? title : undefined;
  const resolvedTestId =
    testId ?? (labelText === undefined ? undefined : `list-item-${testIdKey(labelText)}`);

  const inner = (
    <div className={`flex flex-row items-center self-stretch w-full min-w-0 ${pad} ${py(0)}`}>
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
      // The library's focus classes stay; its sizes and fills are this row's own.
      className={({ defaultClassName = "" }) =>
        `${focusClasses(defaultClassName)} ${rowClasses} ${ROW_FOCUS} text-left`
      }
    >
      {inner}
    </Pressable>
  );
}
