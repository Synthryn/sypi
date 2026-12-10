import type { ReactElement, ReactNode } from "react";
import { useMetrics } from "../ui/metrics.ts";
import { useEnvironment } from "../theme/context.tsx";
import { Button as KitButton } from "../ui/button.tsx";
import { Card as Surface } from "../ui/surfaces.tsx";
import { Capped, LESS_ONE_CELL } from "../ui/rounded.tsx";

/** A bordered group on the page's background, with an optional heading. */
export function Card({
  heading,
  spaced = false,
  children,
}: {
  readonly heading?: string | undefined;
  /** A form: its groups get the density's gap between them. */
  readonly spaced?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { pad, gap } = theme.spacing[config.density];
  // Horizontal padding follows the theme's step; a card is never taller than its content needs.
  const padX = pad.replace(/^p-/u, "px-");
  return (
    <div
      className={`flex flex-col border border-border bg-surface rounded-card ${padX} ${spaced ? gap : ""}`}
    >
      {heading !== undefined && (
        <span className={`${theme.typography.strong} text-ink`}>{heading}</span>
      )}
      {children}
    </div>
  );
}

/** A label column and a value column that line up across the rows of one list. */
export function Labelled({
  label,
  width,
  children,
}: {
  readonly label: string;
  /** Cells of the label column. */
  readonly width: number;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className="flex flex-row gap-2">
      <span className="text-subtle shrink-0" style={{ width: `${width}rem` }}>
        {label}
      </span>
      <div className="flex flex-row flex-1 min-w-0 gap-2 text-ink">{children}</div>
    </div>
  );
}

/**
 * What a list shows while it has nothing to list: an icon, a title, one line of explanation and
 * the one action that fills it.
 */
export function EmptyState({
  title,
  text,
  action,
  focusAction = true,
}: {
  readonly title: string;
  readonly text: string;
  readonly action?:
    | { readonly label: string; readonly run: () => void; readonly testId?: string }
    | undefined;
  /** Whether the action takes the focus when it appears; a page whose field has it keeps it there. */
  readonly focusAction?: boolean;
}): ReactElement {
  const { theme } = useEnvironment();
  const { touch } = useMetrics();
  return (
    <Surface>
      {/* The action drops under the text when beside it the text would be squeezed to a sliver. */}
      <div
        className={`flex ${touch ? "flex-col gap-1" : "flex-row flex-wrap items-center gap-x-4 gap-y-1"}`}
      >
        <div
          className={`flex flex-row items-center gap-2 ${touch ? "flex-1 min-w-0" : "grow shrink min-w-[24ch]"}`}
        >
          <Capped
            fill="bg-selected"
            radius="rounded-pill"
            pad="px-2"
            capPad={LESS_ONE_CELL["px-2"] ?? "px-0"}
            frame="shrink-0"
            className={`text-accent ${theme.typography.headline}`}
          >
            {theme.icons.info}
          </Capped>
          <div className="flex flex-col flex-1 min-w-0">
            <span className={`${theme.typography.strong} text-ink`}>{title}</span>
            <span className="text-subtle break-words">{text}</span>
          </div>
        </div>
        {action !== undefined && action.label !== "" && (
          <KitButton
            {...(action.testId === undefined ? {} : { testId: action.testId })}
            autoFocus={focusAction}
            {...(touch ? {} : { size: "compact" as const })}
            variant="primary"
            label={action.label}
            onPress={action.run}
          />
        )}
      </div>
    </Surface>
  );
}
