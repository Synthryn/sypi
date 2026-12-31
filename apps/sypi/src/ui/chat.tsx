import { useState, type ReactElement, type ReactNode } from "react";
import { useEnvironment } from "../theme/context.tsx";
import { Button } from "./button.tsx";
import { gap, px, py } from "./space.ts";

/** The tone of a context use: quiet until the window is nearly full. */
export function contextGaugeTone(pct: number): "muted" | "warning" | "danger" {
  if (pct >= 90) return "danger";
  if (pct >= 80) return "warning";
  return "muted";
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

interface OutputProps {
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
    <div
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`flex flex-col bg-canvas rounded-control border border-hair ${px(2)} ${py(0)}`}
    >
      {body}
    </div>
  );
}
