import { useState, type ReactElement, type ReactNode } from "react";
import { Button as Pressable } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";
import { Badge, StatusDot } from "./badge.tsx";
import { Button } from "./button.tsx";
import { Chevron, Collapse } from "./collapse.tsx";
import { OnCardProvider } from "./ground.ts";
import { Icon } from "./icon.tsx";
import { Rounded } from "./rounded.tsx";
import { gap, px, py } from "./space.ts";
import { isDangerTone, TONE_TEXT, type Tone } from "./tone.ts";

function statusIcon(status: Tone): IconId | undefined {
  if (isDangerTone(status)) return "danger";
  if (status === "warning") return "warning";
  if (status === "success") return "success";
  if (status === "info") return "info";
  return undefined;
}

export interface ToolCardFrameProps {
  readonly icon?: IconId;
  readonly title: string;
  /** Optional monospace argument or target summary beside the title. */
  readonly arg?: ReactNode;
  /** Added line count chip (`+N`). */
  readonly added?: number;
  /** Removed line count chip (`-N`). */
  readonly removed?: number;
  /** Formatted duration string (e.g. `"1.2 s"`). */
  readonly duration?: string;
  /** Semantic status glyph/tone for the tool execution state. */
  readonly status?: Tone;
  /** Mark active running status dot with pulse (respects reduced motion). */
  readonly running?: boolean;
  readonly badge?: ReactNode;
  readonly collapsible?: boolean;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onToggle?: (open: boolean) => void;
  /** Drop body padding when children draw their own flush surface (code/diff blocks). */
  readonly flush?: boolean;
  readonly footer?: ReactNode;
  readonly className?: string;
  readonly testId?: string;
  readonly children?: ReactNode;
}

/**
 * Hairline-bordered tool card with structured header (icon, title, arg, `+add -del` chips,
 * duration, status glyph, collapse toggle) and `border-t border-border` body/footer dividers.
 */
export function ToolCardFrame({
  icon = "tool",
  title,
  arg,
  added,
  removed,
  duration,
  status,
  running = false,
  badge,
  collapsible = false,
  open: controlled,
  defaultOpen = true,
  onToggle,
  flush = false,
  footer,
  className = "",
  testId,
  children,
}: ToolCardFrameProps): ReactElement {
  const { theme } = useEnvironment();
  const [uncontrolled, setUncontrolled] = useState(defaultOpen);
  const isOpen = collapsible ? (controlled ?? uncontrolled) : true;

  const toggle = (): void => {
    const next = !isOpen;
    if (controlled === undefined) setUncontrolled(next);
    onToggle?.(next);
  };

  const glyph = status === undefined ? undefined : statusIcon(status);
  const headerContent = (
    <div className={`flex flex-row items-center w-full min-w-0 ${gap(1)}`}>
      {collapsible ? (
        <Chevron open={isOpen} closed={theme.icons.chevronRight} opened={theme.icons.chevronDown} />
      ) : null}
      <Icon name={icon} className="text-subtle" />
      <span className={`shrink-0 ${theme.typography.chrome} ${theme.typography.strong} text-ink`}>
        {title}
      </span>
      {arg === undefined ? (
        <div className="flex-1" />
      ) : (
        <span
          className={`min-w-0 flex-1 truncate ${theme.typography.mono} ${theme.typography.footnote}`}
        >
          {arg}
        </span>
      )}
      {added !== undefined && added > 0 ? (
        <span className={`shrink-0 ${theme.typography.mono} text-success`}>{`+${added}`}</span>
      ) : null}
      {removed !== undefined && removed > 0 ? (
        <span className={`shrink-0 ${theme.typography.mono} text-danger`}>{`-${removed}`}</span>
      ) : null}
      {duration === undefined ? null : (
        <span className={`shrink-0 ${theme.typography.footnote}`}>{duration}</span>
      )}
      {running ? (
        <StatusDot tone={status ?? "accent"} pulse label="Running" />
      ) : glyph !== undefined && status !== undefined ? (
        <Icon name={glyph} className={TONE_TEXT[status]} />
      ) : null}
      {typeof badge === "string" ? <Badge tone={status ?? "muted"}>{badge}</Badge> : badge}
    </div>
  );

  return (
    <Rounded
      {...(testId === undefined ? {} : { "data-testid": testId })}
      fill="bg-raised"
      radius="rounded-card"
      outline="border-hair"
      pad=""
      cellPad=""
      className={`flex flex-col ${className}`}
    >
      <OnCardProvider value>
        {collapsible ? (
          <Pressable
            variant="quiet"
            size="sm"
            aria-expanded={isOpen}
            aria-label={title}
            onPress={toggle}
            className={({ isHovered }) =>
              `flex flex-row items-center w-full ${px(2)} ${py(0)} ${isHovered ? "bg-mist" : ""}`
            }
          >
            {headerContent}
          </Pressable>
        ) : (
          <div className={`flex flex-row items-center w-full ${px(2)} ${py(0)}`}>
            {headerContent}
          </div>
        )}
        {children === undefined ? null : (
          <Collapse open={isOpen}>
            <div
              className={`flex flex-col border-t border-border ${flush ? "" : `${px(2)} ${py(1)}`}`}
            >
              {children}
            </div>
          </Collapse>
        )}
        {footer === undefined ? null : (
          <div
            className={`flex flex-row flex-wrap items-center border-t border-border ${gap(1)} ${px(2)} ${py(0)}`}
          >
            {footer}
          </div>
        )}
      </OnCardProvider>
    </Rounded>
  );
}

export interface ApproveCardProps {
  readonly title: string;
  readonly target?: string;
  readonly badgeLabel?: string;
  readonly approveLabel?: string;
  readonly sessionLabel?: string;
  readonly denyLabel?: string;
  readonly note?: string;
  readonly onApprove?: () => void;
  readonly onApproveSession?: () => void;
  readonly onDeny?: () => void;
  readonly className?: string;
  readonly testId?: string;
  readonly children?: ReactNode;
}

/** Structured approval card built on `ToolCardFrame` with Allow / Session / Deny action bar. */
export function ApproveCard({
  title,
  target,
  badgeLabel = "Needs approval",
  approveLabel = "Allow",
  sessionLabel,
  denyLabel = "Deny",
  note,
  onApprove,
  onApproveSession,
  onDeny,
  className = "",
  testId,
  children,
}: ApproveCardProps): ReactElement {
  const { theme } = useEnvironment();
  return (
    <ToolCardFrame
      icon="shield"
      title={title}
      {...(target === undefined ? {} : { arg: target })}
      status="warning"
      badge={<Badge tone="warning">{badgeLabel}</Badge>}
      className={className}
      {...(testId === undefined ? {} : { testId })}
      footer={
        <>
          {onApprove === undefined ? null : (
            <Button label={approveLabel} variant="primary" size="compact" onPress={onApprove} />
          )}
          {sessionLabel !== undefined && onApproveSession !== undefined ? (
            <Button
              label={sessionLabel}
              variant="secondary"
              size="compact"
              onPress={onApproveSession}
            />
          ) : null}
          {onDeny === undefined ? null : (
            <Button label={denyLabel} variant="quiet" size="compact" onPress={onDeny} />
          )}
          {note === undefined ? null : (
            <>
              <div className="flex-1" />
              <span className={theme.typography.caption}>{note}</span>
            </>
          )}
        </>
      }
    >
      {children === undefined ? null : (
        <div className={`${theme.typography.mono} ${theme.typography.chrome} text-ink`}>
          {children}
        </div>
      )}
    </ToolCardFrame>
  );
}
