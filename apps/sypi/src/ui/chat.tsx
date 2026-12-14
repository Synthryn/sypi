import { useState, type ReactElement, type ReactNode } from "react";
import { Button as Pressable } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";
import { Button } from "./button.tsx";
import { Chevron, Collapse } from "./collapse.tsx";
import { Icon } from "./icon.tsx";
import { Rounded } from "./rounded.tsx";
import { gap, px, py } from "./space.ts";
import { ProgressBar } from "./spinner.tsx";
import { TONE_TEXT, type Tone } from "./tone.ts";

export interface ThinkingProps {
  readonly secs?: number;
  readonly live?: boolean;
  readonly defaultOpen?: boolean;
  readonly label?: string;
  readonly className?: string;
  readonly testId?: string;
  readonly children: ReactNode;
}

/** Collapsible reasoning block (`Thought for Ns` / `Thinking…`) with subtle left indent rail. */
export function Thinking({
  secs = 0,
  live = false,
  defaultOpen = false,
  label,
  className = "",
  testId,
  children,
}: ThinkingProps): ReactElement {
  const { theme } = useEnvironment();
  const [open, setOpen] = useState(defaultOpen);
  const heading = label ?? (live ? "Thinking…" : `Thought for ${secs}s`);

  return (
    <div
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`flex flex-col text-subtle ${className}`}
    >
      <Pressable
        variant="quiet"
        size="sm"
        aria-expanded={open}
        aria-label={heading}
        onPress={() => setOpen((prev) => !prev)}
        className={({ isHovered }) =>
          `flex flex-row items-center self-start rounded-control ${px(1)} ${gap(1)} ${theme.typography.chrome} ${
            isHovered ? "bg-mist text-ink" : "text-subtle"
          }`
        }
      >
        <Chevron open={open} closed={theme.icons.chevronRight} opened={theme.icons.chevronDown} />
        <span>{heading}</span>
      </Pressable>
      <Collapse open={open}>
        <div className={`ml-col-1 border-l border-hair pl-col-2 ${theme.typography.footnote}`}>
          {children}
        </div>
      </Collapse>
    </div>
  );
}

/** Semantic tone threshold for context usage percentage. */
export function contextGaugeTone(pct: number): Tone {
  if (pct >= 90) return "danger";
  if (pct >= 80) return "warning";
  return "muted";
}

export interface ContextGaugeProps {
  /** Context window fill percentage (`0` to `100`). */
  readonly pct: number;
  readonly onPress?: () => void;
  readonly onClick?: () => void;
  /** Accessible name (never rendered as a hover tooltip). */
  readonly label?: string;
  readonly width?: number;
  readonly className?: string;
  readonly testId?: string;
}

/** Compact clickable context window usage bar and percentage readout. */
export function ContextGauge({
  pct,
  onPress,
  onClick,
  label = "Context window",
  width = 10,
  className = "",
  testId = "context-gauge",
}: ContextGaugeProps): ReactElement {
  const { theme } = useEnvironment();
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const tone = contextGaugeTone(clamped);
  const barTone: Tone = tone === "muted" ? "accent" : tone;
  const activate = onPress ?? onClick;
  const caption = theme.typography.caption.replace(/\btext-subtle\b/gu, "").trim();

  const content = (
    <div className={`flex flex-row items-center ${gap(1)} ${caption} ${TONE_TEXT[tone]}`}>
      <span className="shrink-0">{`ctx ${clamped}%`}</span>
      <ProgressBar value={clamped} size="sm" width={width} tone={barTone} label={label} />
    </div>
  );

  if (activate === undefined) {
    return (
      <div
        aria-label={`${label} ${clamped}%`}
        data-testid={testId}
        data-tone={tone}
        className={`flex flex-row items-center rounded-control ${px(1)} ${className}`}
      >
        {content}
      </div>
    );
  }

  return (
    <Pressable
      variant="quiet"
      size="sm"
      aria-label={`${label} ${clamped}%`}
      data-testid={testId}
      data-tone={tone}
      onPress={activate}
      className={({ isHovered }) =>
        `flex flex-row items-center rounded-control ${px(1)} ${isHovered ? "bg-mist" : ""} ${className}`
      }
    >
      {content}
    </Pressable>
  );
}

export interface SeparatorProps {
  readonly icon?: IconId;
  readonly tone?: Tone;
  readonly action?: ReactNode;
  readonly className?: string;
  readonly testId?: string;
  readonly children: ReactNode;
}

/** Centered label divider for fork, compaction, model switch, or date boundaries. */
export function Separator({
  icon,
  tone = "muted",
  action,
  className = "",
  testId,
  children,
}: SeparatorProps): ReactElement {
  const { config, theme } = useEnvironment();
  const rule = config.appearance.ascii ? (
    <span aria-hidden="true" className="flex-1 overflow-hidden text-subtle-low">
      {"-".repeat(40)}
    </span>
  ) : (
    <div aria-hidden="true" className="flex-1 border-t border-hair" />
  );
  const labelColor = tone === "muted" || tone === "neutral" ? "text-subtle" : TONE_TEXT[tone];

  return (
    <div
      role="separator"
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`flex flex-row items-center ${gap(1)} ${py(0)} ${theme.typography.footnote} ${className}`}
    >
      {rule}
      <div className={`flex flex-row items-center min-w-0 shrink ${gap(1)} ${labelColor}`}>
        {icon === undefined ? null : <Icon name={icon} />}
        <span className="truncate">{children}</span>
      </div>
      {action}
      {rule}
    </div>
  );
}

const DEFAULT_COLLAPSE_LINES = 8;

function classifyOutputLine(line: string): { readonly tone: string; readonly text: string } {
  const lead = line[0];
  if (lead === "!") return { tone: "text-danger", text: line.slice(1) };
  if (lead === "#") return { tone: "text-subtle", text: line.slice(1) };
  if (lead === "+") return { tone: "text-success", text: line };
  if (lead === "-") return { tone: "text-danger", text: line };
  if (lead === "~") return { tone: "text-warning", text: line };
  return { tone: "text-ink", text: line === "" ? " " : line };
}

export interface OutputProps {
  readonly lines?: readonly string[];
  readonly children?: ReactNode;
  /** Collapse outputs longer than this many lines behind a "Show more" toggle (default 8). */
  readonly maxCollapsedLines?: number;
  readonly defaultExpanded?: boolean;
  /** Omit outer card frame when embedded flush inside another surface. */
  readonly bare?: boolean;
  readonly numbered?: boolean;
  readonly className?: string;
  readonly testId?: string;
}

/** Monospace command/tool output block with automatic long-output collapse (>8 lines) and toggle. */
export function Output({
  lines,
  children,
  maxCollapsedLines = DEFAULT_COLLAPSE_LINES,
  defaultExpanded = false,
  bare = false,
  numbered = false,
  className = "",
  testId,
}: OutputProps): ReactElement {
  const { theme } = useEnvironment();
  const [expanded, setExpanded] = useState(defaultExpanded);

  const resolvedLines: readonly string[] | undefined =
    lines ?? (typeof children === "string" ? children.split("\n") : undefined);
  const total = resolvedLines?.length ?? 0;
  const canCollapse = resolvedLines !== undefined && total > maxCollapsedLines;
  const visible =
    canCollapse && !expanded ? resolvedLines.slice(0, maxCollapsedLines) : resolvedLines;
  const hiddenCount = canCollapse && !expanded ? total - maxCollapsedLines : 0;

  const body = (
    <div
      className={`flex flex-col ${theme.typography.mono} ${theme.typography.chrome} ${className}`}
    >
      {visible === undefined ? (
        <div className="text-ink">{children}</div>
      ) : (
        visible.map((line, index) => {
          const parsed = classifyOutputLine(line);
          return (
            <div key={index} className={`flex flex-row ${gap(1)} ${parsed.tone}`}>
              {numbered ? (
                <span className="w-[4ch] shrink-0 text-right text-subtle">{index + 1}</span>
              ) : null}
              <span className="min-w-0 flex-1">{parsed.text}</span>
            </div>
          );
        })
      )}
      {canCollapse ? (
        <div className="pt-row-1 flex flex-row items-center">
          <Button
            label={expanded ? "Show less" : `Show more (${hiddenCount} more)`}
            variant="quiet"
            size="compact"
            testId={testId === undefined ? "output-toggle" : `${testId}-toggle`}
            onPress={() => setExpanded((prev) => !prev)}
          />
        </div>
      ) : null}
    </div>
  );

  if (bare) {
    return (
      <div
        {...(testId === undefined ? {} : { "data-testid": testId })}
        className={`flex flex-col bg-canvas ${px(2)} ${py(0)}`}
      >
        {body}
      </div>
    );
  }

  return (
    <Rounded
      {...(testId === undefined ? {} : { "data-testid": testId })}
      fill="bg-canvas"
      radius="rounded-control"
      outline="border-hair"
      pad={`${px(2)} ${py(0)}`}
      cellPad={px(1)}
      className="flex flex-col"
    >
      {body}
    </Rounded>
  );
}
