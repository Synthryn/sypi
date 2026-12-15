import { HintLine } from "../hint-line.tsx";
import { useContext, type ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { ProgressBar, Refocus, gap, gapY, px, py } from "../../ui/index.ts";

const SHORT_LABELS: Readonly<Record<string, string>> = {
  welcome: "Welcome",
  starter: "Starter",
  import: "Import",
  provider: "Providers",
  grants: "Permissions",
  permissions: "Permissions",
  bundles: "Plugins",
  theme: "Theme",
  keys: "Keys",
  done: "Done",
};

/** Short human label for a step id (used in the desktop step rail and narrow progress header). */
export function stepRailLabel(id: string, text: Readonly<Record<string, string>>): string {
  const short = SHORT_LABELS[id];
  if (short !== undefined) return short;
  return text[`${id}Title`] ?? id;
}

/**
 * Wide-desktop left step rail (`>= 90` cols): numbered circles for current/upcoming steps,
 * completed checkmarks for finished steps, and clickable jump-back to completed steps.
 */
export function StepRail({
  steps,
  current,
  onSelect,
}: {
  readonly steps: readonly string[];
  readonly current: number;
  readonly onSelect: (index: number) => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const refocus = useContext(Refocus);
  const text = config.onboarding.text;
  const doneGlyph = config.appearance.ascii ? "+" : theme.icons.success;

  return (
    <nav
      aria-label="Setup steps"
      data-testid="onboarding-step-rail"
      className={`flex flex-col shrink-0 w-[22ch] border-r border-hair bg-surface overflow-y-auto ${px(1)} ${py(1)} ${gapY(0)}`}
    >
      {steps.map((stepId, index) => {
        const isCurrent = index === current;
        const isDone = index < current;
        const label = stepRailLabel(stepId, text);
        const badge = isDone ? doneGlyph : `${index + 1}`;
        const badgeClass = isCurrent
          ? "text-accent font-semibold"
          : isDone
            ? "text-success"
            : "text-subtle";
        const rowClass = isCurrent
          ? "bg-selected text-ink font-semibold"
          : isDone
            ? "text-ink hover:bg-mist"
            : "text-subtle";

        if (isDone) {
          return (
            <div
              key={`${index}:${stepId}`}
              role="button"
              aria-label={`Go to step ${index + 1}: ${label}`}
              data-testid={`onboarding-rail-${stepId}`}
              onPointerDown={() => {
                onSelect(index);
                refocus();
              }}
              className={`flex flex-row items-center rounded-control ${px(1)} ${gap(1)} ${theme.typography.chrome} ${rowClass}`}
            >
              <span className={`w-[2ch] shrink-0 text-center ${badgeClass}`}>{badge}</span>
              <span className="min-w-0 flex-1 truncate">{label}</span>
            </div>
          );
        }

        return (
          <div
            key={`${index}:${stepId}`}
            data-testid={`onboarding-rail-${stepId}`}
            aria-current={isCurrent ? "step" : undefined}
            className={`flex flex-row items-center rounded-control ${px(1)} ${gap(1)} ${theme.typography.chrome} ${rowClass}`}
          >
            <span className={`w-[2ch] shrink-0 text-center ${badgeClass}`}>{badge}</span>
            <span className="min-w-0 flex-1 truncate">{label}</span>
          </div>
        );
      })}
    </nav>
  );
}

/** Narrow / phone progress header (`< 90` cols): `Step X of N` + `ProgressBar`. */
export function NarrowProgress({
  step,
  total,
  stepId,
}: {
  readonly step: number;
  readonly total: number;
  readonly stepId: string;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const count = Math.max(1, total);
  const pct = count <= 1 ? 100 : Math.round((step / (count - 1)) * 100);
  const label = stepRailLabel(stepId, config.onboarding.text);
  return (
    <div data-testid="onboarding-narrow-progress" className={`flex flex-col shrink-0 ${gapY(0)}`}>
      <div className={`flex flex-row items-center ${gap(1)}`}>
        <span className={`${theme.typography.footnote} text-subtle`}>
          {`Step ${step + 1} of ${count} · ${label}`}
        </span>
      </div>
      <ProgressBar value={pct} size="sm" width={24} label="Setup progress" />
    </div>
  );
}

/** Minimal's header: the step's name and count, then a dot per step (done, here, to come). */
export function MinimalHeader({
  step,
  total,
  label,
}: {
  readonly step: number;
  readonly total: number;
  readonly label: string;
}): ReactElement {
  const { theme } = useEnvironment();
  const dots = Array.from({ length: total }, (_, at) =>
    at < step ? "\u25cf" : at === step ? "\u25c9" : "\u25cb",
  ).join(" ");
  return (
    <div data-testid="onboarding-header" className="flex flex-col shrink-0 border-b border-hair">
      <div className="flex flex-row">
        <span
          className={`${theme.typography.strong} text-accent truncate`}
        >{`\u25c6 ${label}`}</span>
        <div className="flex-1" />
        <span className="text-subtle">{`${step + 1} of ${total}`}</span>
      </div>
      <span className="text-accent">{dots}</span>
    </div>
  );
}

/** Minimal's footer: the key hints on one line in place of buttons. */
export function MinimalFooter({
  hints,
  width,
}: {
  readonly hints: string;
  readonly width: number;
}): ReactElement {
  return (
    <div data-testid="onboarding-footer" className="flex flex-row shrink-0 border-t border-hair">
      <HintLine hints={hints} align="text-left" width={width} onNarrow />
    </div>
  );
}
