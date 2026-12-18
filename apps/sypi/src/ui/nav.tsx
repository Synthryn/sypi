import { useState, type ReactElement, type ReactNode } from "react";
import { Button as Pressable, Tab, TabList, Tabs as SytuiTabs } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";
import { StatusDot } from "./badge.tsx";
import { Chevron, Collapse } from "./collapse.tsx";
import { Icon } from "./icon.tsx";
import { gap, gapY, px, py, type Cols } from "./space.ts";
import { testIdKey } from "./test-id.ts";
import { TONE_TEXT, type Tone } from "./tone.ts";

export { List, ListHeading, ListItem, type ListItemProps, type ListProps } from "./list-item.tsx";

export interface TabItem {
  readonly id: string;
  readonly label: string;
  readonly count?: number;
  readonly disabled?: boolean;
}

export interface TabsProps {
  readonly items: readonly (string | TabItem)[];
  readonly value?: string;
  readonly defaultValue?: string;
  readonly onChange?: (id: string) => void;
  readonly counts?: Readonly<Record<string, number>>;
  readonly dense?: boolean;
  readonly label?: string;
  readonly className?: string;
  readonly testId?: string;
  readonly children?: ReactNode;
}

/** Tab bar wrapping SyTUI's `Tabs`, `TabList`, and `Tab` with optional count badges. */
export function Tabs({
  items,
  value,
  defaultValue,
  onChange,
  counts,
  dense = false,
  label = "Tabs",
  className = "",
  testId,
  children,
}: TabsProps): ReactElement {
  const { theme } = useEnvironment();
  const normalized: readonly TabItem[] = items.map((item) =>
    typeof item === "string"
      ? {
          id: item,
          label: item,
          ...(counts?.[item] === undefined ? {} : { count: counts[item] }),
        }
      : {
          ...item,
          ...(item.count === undefined && counts?.[item.id] !== undefined
            ? { count: counts[item.id] }
            : {}),
        },
  );
  const disabledKeys = normalized.filter((item) => item.disabled === true).map((item) => item.id);
  const initialKey = defaultValue ?? normalized[0]?.id;

  return (
    <SytuiTabs
      {...(value === undefined ? {} : { selectedKey: value })}
      {...(value === undefined && initialKey !== undefined
        ? { defaultSelectedKey: initialKey }
        : {})}
      {...(onChange === undefined
        ? {}
        : {
            onSelectionChange: (key) => onChange(String(key)),
          })}
      {...(disabledKeys.length > 0 ? { disabledKeys } : {})}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={({ defaultClassName }) => `${defaultClassName ?? ""} flex flex-col ${className}`}
    >
      <TabList
        aria-label={label}
        className={({ defaultClassName }) =>
          `${defaultClassName ?? ""} flex flex-row items-center overflow-x-auto border-b border-hair ${gap(1)}`
        }
      >
        {normalized.map((item) => (
          <Tab
            key={item.id}
            id={item.id}
            textValue={item.label}
            className={({ isSelected, isHovered, isDisabled }) =>
              `flex flex-row items-center shrink-0 rounded-control ${dense ? px(1) : px(2)} ${theme.typography.chrome} ${
                isDisabled
                  ? "text-subtle"
                  : isSelected
                    ? "bg-selected text-ink font-semibold"
                    : isHovered
                      ? "bg-mist text-ink"
                      : "text-subtle"
              }`
            }
          >
            <div className={`flex flex-row items-center ${gap(1)}`}>
              <span>{item.label}</span>
              {item.count === undefined ? null : (
                <span className={theme.typography.caption}>{item.count}</span>
              )}
            </div>
          </Tab>
        ))}
      </TabList>
      {children}
    </SytuiTabs>
  );
}

export interface NavListItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: IconId;
}

export interface NavListProps {
  readonly items: readonly (string | NavListItem)[];
  readonly value: string;
  readonly onChange: (id: string) => void;
  readonly horizontal?: boolean;
  readonly label?: string;
  readonly className?: string;
  readonly testId?: string;
  readonly children?: ReactNode;
}

/** Destination navigation rail (vertical beside content or horizontal strip). */
export function NavList({
  items,
  value,
  onChange,
  horizontal = false,
  label = "Navigation",
  className = "",
  testId,
  children,
}: NavListProps): ReactElement {
  const { theme } = useEnvironment();
  const normalized: readonly NavListItem[] = items.map((item) =>
    typeof item === "string" ? { id: item, label: item } : item,
  );
  return (
    <nav
      aria-label={label}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`flex shrink-0 bg-surface ${
        horizontal
          ? `flex-row overflow-x-auto border-b border-hair ${gap(1)} ${px(1)} ${py(0)}`
          : `flex-col overflow-y-auto border-r border-hair ${gapY(0)} ${px(1)} ${py(1)}`
      } ${className}`}
    >
      {normalized.map((item) => {
        const active = item.id === value;
        return (
          <Pressable
            key={item.id}
            variant="quiet"
            size="sm"
            aria-label={item.label}
            aria-current={active ? "page" : undefined}
            data-testid={`nav-${testIdKey(item.id)}`}
            onPress={() => onChange(item.id)}
            className={({ isHovered }) =>
              `flex flex-row items-center shrink-0 rounded-control ${px(2)} ${gap(1)} ${theme.typography.chrome} ${
                active ? "bg-selected text-ink" : isHovered ? "bg-mist text-ink" : "text-subtle"
              }`
            }
          >
            {item.icon === undefined ? null : <Icon name={item.icon} />}
            <span className="truncate">{item.label}</span>
          </Pressable>
        );
      })}
      {children}
    </nav>
  );
}

export interface DisclosureProps {
  readonly title: string;
  readonly badge?: ReactNode;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onToggle?: (open: boolean) => void;
  /** Columns the content is indented from the trigger's edge (default 2). */
  readonly indent?: Cols;
  readonly className?: string;
  readonly testId?: string;
  readonly children: ReactNode;
}

/** Collapsible disclosure section using the kit's animated `Chevron` and `Collapse`. */
export function Disclosure({
  title,
  badge,
  open: controlled,
  defaultOpen = false,
  onToggle,
  indent = 2,
  className = "",
  testId,
  children,
}: DisclosureProps): ReactElement {
  const { theme } = useEnvironment();
  const [uncontrolled, setUncontrolled] = useState(defaultOpen);
  const isOpen = controlled ?? uncontrolled;
  const toggle = (): void => {
    const next = !isOpen;
    if (controlled === undefined) setUncontrolled(next);
    onToggle?.(next);
  };

  return (
    <div
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`flex flex-col ${className}`}
    >
      <Pressable
        variant="quiet"
        size="sm"
        aria-expanded={isOpen}
        aria-label={title}
        onPress={toggle}
        className={({ isHovered }) =>
          `flex flex-row items-center w-full rounded-control ${px(1)} ${gap(2)} ${theme.typography.chrome} ${
            isHovered ? "bg-mist text-ink" : "text-subtle"
          }`
        }
      >
        <Chevron open={isOpen} closed={theme.icons.chevronRight} opened={theme.icons.chevronDown} />
        <span className="min-w-0 truncate">{title}</span>
        {badge}
      </Pressable>
      <Collapse open={isOpen}>
        <div className={`flex flex-col ${px(indent)} ${py(0)}`}>{children}</div>
      </Collapse>
    </div>
  );
}

export interface StepsProps {
  /** 1-based current step index. */
  readonly current: number;
  readonly total: number;
  readonly labels?: readonly string[];
  readonly vertical?: boolean;
  readonly className?: string;
  readonly testId?: string;
}

function stepGlyph(isDone: boolean, isCurrent: boolean, ascii: boolean, doneGlyph: string): string {
  if (isDone) return doneGlyph;
  if (isCurrent) return ascii ? "*" : "\u25cf";
  return ascii ? "." : "\u25cb";
}

/** Step indicator for desktop rails (vertical with labels) and narrow compact progress. */
export function Steps({
  current,
  total,
  labels,
  vertical = false,
  className = "",
  testId,
}: StepsProps): ReactElement {
  const { config, theme } = useEnvironment();
  const ascii = config.appearance.ascii;
  const count = Math.max(1, total);

  if (vertical && labels !== undefined && labels.length > 0) {
    return (
      <div
        role="img"
        aria-label={`Step ${current} of ${count}`}
        {...(testId === undefined ? {} : { "data-testid": testId })}
        className={`flex flex-col ${gapY(0)} ${className}`}
      >
        {labels.slice(0, count).map((stepLabel, idx) => {
          const step = idx + 1;
          const isCurrent = step === current;
          const isDone = step < current;
          const toneClass = isCurrent ? "text-accent" : isDone ? "text-success" : "text-subtle";
          return (
            <div key={step} className={`flex flex-row items-center ${gap(1)}`}>
              <span className={`shrink-0 ${toneClass}`}>
                {stepGlyph(isDone, isCurrent, ascii, theme.icons.success)}
              </span>
              <span
                className={`truncate ${theme.typography.chrome} ${isCurrent ? "text-ink font-semibold" : "text-subtle"}`}
              >
                {stepLabel}
              </span>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div
      role="img"
      aria-label={`Step ${current} of ${count}`}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`flex flex-row items-center justify-center ${gap(1)} ${className}`}
    >
      {Array.from({ length: count }, (_, idx) => {
        const step = idx + 1;
        const isCurrent = step === current;
        const isDone = step < current;
        const toneClass = isCurrent
          ? "text-accent"
          : isDone
            ? "text-accent-dim"
            : "text-subtle-low";
        return (
          <span key={step} className={toneClass}>
            {stepGlyph(isDone, isCurrent, ascii, ascii ? "+" : "\u25cf")}
          </span>
        );
      })}
    </div>
  );
}

export interface StatusItemProps {
  readonly onPress?: () => void;
  readonly onClick?: () => void;
  readonly tone?: Tone;
  readonly live?: boolean;
  readonly dot?: boolean;
  readonly icon?: IconId;
  /** Accessible name (never rendered as a hover tooltip). */
  readonly label?: string;
  readonly className?: string;
  readonly testId?: string;
  readonly children: ReactNode;
}

/** Clickable or static statusline segment with semantic tone and optional live dot. */
export function StatusItem({
  onPress,
  onClick,
  tone,
  live = false,
  dot = false,
  icon,
  label,
  className = "",
  testId,
  children,
}: StatusItemProps): ReactElement {
  const { theme } = useEnvironment();
  const activate = onPress ?? onClick;
  const color = live ? "text-accent" : tone === undefined ? "text-subtle" : TONE_TEXT[tone];
  const baseClass = `flex flex-row items-center shrink-0 rounded-control ${px(1)} ${gap(1)} ${theme.typography.footnote.replace(/\btext-subtle\b/gu, "").trim()} ${color} ${className}`;
  const body = (
    <>
      {dot ? <StatusDot tone={live ? "success" : (tone ?? "success")} pulse={live} /> : null}
      {icon === undefined ? null : <Icon name={icon} />}
      <span>{children}</span>
    </>
  );

  if (activate === undefined) {
    return (
      <span
        {...(label === undefined ? {} : { "aria-label": label })}
        {...(testId === undefined ? {} : { "data-testid": testId })}
        className={baseClass}
      >
        {body}
      </span>
    );
  }

  return (
    <Pressable
      variant="quiet"
      size="sm"
      {...(label === undefined ? {} : { "aria-label": label })}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      onPress={activate}
      className={({ isHovered }) => `${baseClass} ${isHovered ? "bg-mist text-ink" : ""}`}
    >
      {body}
    </Pressable>
  );
}
