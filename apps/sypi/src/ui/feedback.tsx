import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../theme/context.tsx";
import { EmptyState } from "./card.tsx";
import { gap, gapY, py } from "./space.ts";
import { Spinner } from "./spinner.tsx";
import { type Tone } from "./tone.ts";

interface LoadingProps {
  readonly label?: string;
  readonly tone?: Tone;
  readonly className?: string;
  readonly testId?: string;
}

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

interface SkeletonProps {
  readonly rows?: number;
  readonly className?: string;
  readonly testId?: string;
}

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

interface ErrorStateProps {
  readonly title: string;
  readonly detail?: ReactNode;
  readonly retryLabel?: string;
  readonly onRetry?: () => void;
  readonly className?: string;
  readonly testId?: string;
}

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
