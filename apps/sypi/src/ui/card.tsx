import type { ReactElement, ReactNode } from "react";
import { Separator as SytuiSeparator } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";
import { Badge } from "./badge.tsx";
import { Button } from "./button.tsx";
import { Icon } from "./icon.tsx";
import { useMetrics } from "./metrics.ts";
import { Rounded } from "./rounded.tsx";
import { gap, gapY, px, py } from "./space.ts";
import { Heading } from "./text.tsx";
import { isDangerTone, isMutedTone, TONE_SOFT, TONE_TEXT, type Tone } from "./tone.ts";

export { Card } from "./surfaces.tsx";

export interface SectionProps {
  readonly title: string;
  readonly hint?: ReactNode;
  readonly right?: ReactNode;
  readonly className?: string;
  readonly testId?: string;
  readonly children?: ReactNode;
}

/** A titled group inside a page or dialog: heading, optional help line, trailing slot, and content. */
export function Section({
  title,
  hint,
  right,
  className = "",
  testId,
  children,
}: SectionProps): ReactElement {
  const { theme } = useEnvironment();
  return (
    <section
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`flex flex-col ${gapY(1)} ${className}`}
    >
      <div className={`flex flex-row items-center ${gap(1)}`}>
        <div className="flex flex-col flex-1 min-w-0">
          <Heading level={3} truncate>
            {title}
          </Heading>
          {hint === undefined ? null : <div className={theme.typography.footnote}>{hint}</div>}
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}

export interface PageProps {
  readonly icon?: IconId;
  readonly title: string;
  readonly sub?: ReactNode;
  readonly badge?: string;
  readonly tone?: Tone;
  readonly badges?: ReactNode;
  readonly actions?: ReactNode;
  readonly wide?: boolean;
  readonly className?: string;
  readonly testId?: string;
  readonly children: ReactNode;
}

/** Centered page body with responsive margins, title header row, subtitle, and stacked content. */
export function Page({
  icon,
  title,
  sub,
  badge,
  tone = "muted",
  badges,
  actions,
  wide = false,
  className = "",
  testId,
  children,
}: PageProps): ReactElement {
  const { theme } = useEnvironment();
  const { page } = useMetrics();
  return (
    <div
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`mx-auto flex w-full flex-col ${gapY(1)} ${px(page)} ${py(1)} ${wide ? "max-w-[110ch]" : "max-w-[92ch]"} ${className}`}
    >
      <div className="flex flex-col">
        <div className={`flex flex-row flex-wrap items-center ${gap(1)}`}>
          {icon === undefined ? null : <Icon name={icon} className="text-subtle" />}
          <Heading level={1} truncate>
            {title}
          </Heading>
          {badge === undefined ? null : <Badge tone={tone}>{badge}</Badge>}
          {badges}
          <div className="flex-1" />
          {actions === undefined ? null : (
            <div className={`flex flex-row items-center ${gap(1)}`}>{actions}</div>
          )}
        </div>
        {sub === undefined ? null : <div className={theme.typography.footnote}>{sub}</div>}
      </div>
      {children}
    </div>
  );
}

function noticeIcon(tone: Tone): IconId {
  if (isDangerTone(tone)) return "danger";
  if (tone === "warning") return "warning";
  if (tone === "success") return "success";
  return "info";
}

export interface NoticeProps {
  readonly tone?: Tone;
  readonly icon?: IconId;
  readonly className?: string;
  readonly testId?: string;
  readonly children: ReactNode;
}

/** Flow-layout tone-tinted callout surface without side-stripe borders. */
export function Notice({
  tone = "info",
  icon,
  className = "",
  testId,
  children,
}: NoticeProps): ReactElement {
  const { theme } = useEnvironment();
  const muted = isMutedTone(tone);
  const fill = muted ? "bg-surface" : TONE_SOFT[tone];
  const resolvedIcon = icon ?? (muted ? undefined : noticeIcon(tone));
  return (
    <Rounded
      {...(testId === undefined ? {} : { "data-testid": testId })}
      fill={fill}
      radius="rounded-control"
      pad={`${px(2)} ${py(0)}`}
      cellPad={px(1)}
      {...(muted ? { outline: "border-hair" } : {})}
      className={`flex flex-row items-start ${gap(1)} ${theme.typography.body} ${muted ? "text-subtle" : "text-ink"} ${className}`}
    >
      {resolvedIcon === undefined ? null : <Icon name={resolvedIcon} className={TONE_TEXT[tone]} />}
      <div className="min-w-0 flex-1">{children}</div>
    </Rounded>
  );
}

export interface EmptyStateProps {
  readonly icon?: IconId;
  readonly iconTone?: Tone;
  readonly title: string;
  readonly hint?: ReactNode;
  readonly action?: ReactNode;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
  readonly className?: string;
  readonly testId?: string;
}

/** Centered empty-state layout: icon, sentence, optional hint, and optional primary action. */
export function EmptyState({
  icon,
  iconTone = "muted",
  title,
  hint,
  action,
  actionLabel,
  onAction,
  className = "",
  testId,
}: EmptyStateProps): ReactElement {
  const { theme } = useEnvironment();
  const resolvedAction =
    action ??
    (actionLabel !== undefined && onAction !== undefined ? (
      <Button label={actionLabel} variant="primary" onPress={onAction} />
    ) : null);
  return (
    <div
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`flex flex-col items-center justify-center text-center ${gapY(1)} ${px(2)} ${py(2)} ${className}`}
    >
      {icon === undefined ? null : <Icon name={icon} className={TONE_TEXT[iconTone]} />}
      <span className={`${theme.typography.body} ${theme.typography.strong} text-ink`}>
        {title}
      </span>
      {hint === undefined ? null : (
        <div className={`max-w-[52ch] ${theme.typography.footnote}`}>{hint}</div>
      )}
      {resolvedAction === null ? null : <div className="pt-row-1">{resolvedAction}</div>}
    </div>
  );
}

export interface DividerProps {
  readonly vertical?: boolean;
  readonly label?: string;
  readonly className?: string;
  readonly testId?: string;
}

/** Hairline horizontal or vertical rule with clean ASCII fallback. */
export function Divider({
  vertical = false,
  label,
  className = "",
  testId,
}: DividerProps): ReactElement {
  const { config } = useEnvironment();
  if (config.appearance.ascii) {
    return (
      <div
        role="separator"
        aria-orientation={vertical ? "vertical" : "horizontal"}
        {...(label === undefined ? {} : { "aria-label": label })}
        {...(testId === undefined ? {} : { "data-testid": testId })}
        className={
          vertical
            ? `shrink-0 self-stretch text-subtle-low ${className}`
            : `w-full overflow-hidden text-subtle-low ${className}`
        }
      >
        {vertical ? "|" : "-".repeat(120)}
      </div>
    );
  }
  return (
    <SytuiSeparator
      orientation={vertical ? "vertical" : "horizontal"}
      {...(label === undefined ? {} : { "aria-label": label })}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={() =>
        `${vertical ? "self-stretch border-l border-hair" : "w-full border-t border-hair"} ${className}`
      }
    />
  );
}
