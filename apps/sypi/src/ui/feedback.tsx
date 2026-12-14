import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";
import { Button, IconButton } from "./button.tsx";
import { EmptyState } from "./card.tsx";
import { Icon } from "./icon.tsx";
import { Rounded } from "./rounded.tsx";
import { gap, gapY, px, py } from "./space.ts";
import { Spinner } from "./spinner.tsx";
import { isDangerTone, TONE_SOFT, TONE_TEXT, type Tone } from "./tone.ts";

function bannerIcon(tone: Tone): IconId {
  if (isDangerTone(tone)) return "danger";
  if (tone === "warning") return "warning";
  if (tone === "success") return "success";
  return "info";
}

export interface BannerProps {
  readonly tone?: Tone;
  readonly icon?: IconId;
  readonly title?: ReactNode;
  readonly description?: ReactNode;
  /** Either an action button label (paired with `onAction`) or a custom action element. */
  readonly action?: ReactNode;
  readonly onAction?: () => void;
  readonly onDismiss?: () => void;
  readonly className?: string;
  readonly testId?: string;
  readonly children?: ReactNode;
}

/** Flow-layout tinted status banner with optional action and dismiss control (no side stripes). */
export function Banner({
  tone = "info",
  icon,
  title,
  description,
  action,
  onAction,
  onDismiss,
  className = "",
  testId,
  children,
}: BannerProps): ReactElement {
  const { config, theme } = useEnvironment();
  const resolvedIcon = icon ?? bannerIcon(tone);
  const actionControl =
    typeof action === "string" && onAction !== undefined ? (
      <Button label={action} size="compact" variant="quiet" onPress={onAction} />
    ) : (
      action
    );

  return (
    <Rounded
      role="status"
      {...(testId === undefined ? {} : { "data-testid": testId })}
      fill={TONE_SOFT[tone]}
      radius="rounded-control"
      pad={`${px(2)} ${py(0)}`}
      cellPad={px(1)}
      className={`flex flex-row items-center ${gap(1)} ${theme.typography.chrome} text-ink ${className}`}
    >
      <Icon name={resolvedIcon} className={TONE_TEXT[tone]} />
      <div className="flex flex-col flex-1 min-w-0">
        {title === undefined ? null : (
          <span className={`${theme.typography.strong} text-ink`}>{title}</span>
        )}
        {description === undefined ? null : (
          <span className={theme.typography.footnote}>{description}</span>
        )}
        {children}
      </div>
      {actionControl}
      {onDismiss === undefined ? null : (
        <IconButton
          icon="close"
          variant="close"
          size="compact"
          label={config.responsive.closeLabel}
          onPress={onDismiss}
        />
      )}
    </Rounded>
  );
}

export interface LoadingProps {
  readonly label?: string;
  readonly tone?: Tone;
  readonly className?: string;
  readonly testId?: string;
}

/** Inline loading row pairing the kit `Spinner` with a quiet status label. */
export function Loading({
  label = "Loading…",
  tone = "muted",
  className = "",
  testId,
}: LoadingProps): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`flex flex-row items-center ${gap(1)} ${py(1)} ${theme.typography.footnote} ${className}`}
    >
      <Spinner tone={tone} label={label} />
      <span>{label}</span>
    </div>
  );
}

const SKELETON_WIDTHS = [88, 65, 76, 54, 82, 60] as const;

export interface SkeletonProps {
  readonly rows?: number;
  readonly className?: string;
  readonly testId?: string;
}

/** Static dim placeholder bars while content loads (no looping idle animation). */
export function Skeleton({ rows = 3, className = "", testId }: SkeletonProps): ReactElement {
  const { config } = useEnvironment();
  const count = Math.max(1, rows);
  const block = config.appearance.ascii ? "=" : "\u2591";
  return (
    <div
      aria-busy="true"
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`flex flex-col ${gapY(1)} ${className}`}
    >
      {Array.from({ length: count }, (_, idx) => {
        const widthPct = SKELETON_WIDTHS[idx % SKELETON_WIDTHS.length] ?? 72;
        const cells = Math.max(8, Math.round(widthPct / 3));
        return (
          <div
            key={idx}
            style={{ width: `${widthPct}%` }}
            className="h-[1rem] overflow-hidden rounded-sm bg-mist text-subtle-low"
          >
            {block.repeat(cells)}
          </div>
        );
      })}
    </div>
  );
}

export interface ErrorStateProps {
  readonly title: string;
  readonly detail?: ReactNode;
  readonly retryLabel?: string;
  readonly onRetry?: () => void;
  readonly className?: string;
  readonly testId?: string;
}

/** Structured failure state with danger icon, title, explanation, and optional Retry primary button. */
export function ErrorState({
  title,
  detail,
  retryLabel = "Retry",
  onRetry,
  className = "",
  testId,
}: ErrorStateProps): ReactElement {
  return (
    <EmptyState
      icon="danger"
      iconTone="danger"
      title={title}
      {...(detail === undefined ? {} : { hint: detail })}
      {...(onRetry === undefined ? {} : { actionLabel: retryLabel, onAction: onRetry })}
      className={className}
      {...(testId === undefined ? {} : { testId })}
    />
  );
}
