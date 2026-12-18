import { parseHints } from "../key-hints.tsx";
import { useContext, type ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { GemMark } from "../../shell/gem-mark.tsx";
import { barBox } from "../../shell/responsive.ts";
import {
  Kbd,
  ProgressBar,
  Refocus,
  gap,
  gapY,
  px,
  py,
  useBarRule,
  useMetrics,
} from "../../ui/index.ts";
import { Btn } from "./parts.tsx";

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
 * Wide-desktop left step rail (`>= 90` cols): a ringed number for the current step, an accent
 * check for finished ones (clickable to jump back) and a plain number for the ones ahead.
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
  const rule = useBarRule("right");
  const text = config.onboarding.text;
  const ascii = config.appearance.ascii;
  const circle = ascii ? "" : "rounded-full";
  const doneGlyph = ascii ? "x" : theme.icons.success;

  return (
    <nav
      aria-label="Setup steps"
      data-testid="onboarding-step-rail"
      className={`flex flex-col shrink-0 w-[27ch] ${rule.frame} bg-surface overflow-y-auto pl-2 pr-1 ${py(1)} ${gapY(0)}`}
    >
      {steps.map((stepId, index) => {
        const isCurrent = index === current;
        const isDone = index < current;
        const label = stepRailLabel(stepId, text);
        const badge = isDone ? (
          <span className={`bg-accent text-on-accent ${circle}`}> {doneGlyph} </span>
        ) : isCurrent ? (
          <span className={`text-accent bg-accent/25 ${circle}`}>{`(${index + 1})`}</span>
        ) : (
          <span className="text-subtle"> {index + 1} </span>
        );
        const rowClass = isCurrent
          ? "bg-selected text-ink"
          : isDone
            ? "text-ink hover:bg-mist"
            : "text-subtle";
        return (
          <div
            key={`${index}:${stepId}`}
            data-testid={`onboarding-rail-${stepId}`}
            aria-current={isCurrent ? "step" : undefined}
            {...(isDone
              ? {
                  role: "button",
                  "aria-label": `Go to step ${index + 1}: ${label}`,
                  onPointerDown: () => {
                    onSelect(index);
                    refocus();
                  },
                }
              : {})}
            style={{ height: "2rem" }}
            className={`flex flex-row shrink-0 items-center rounded-control ${px(1)} ${gap(1)} ${theme.typography.chrome} ${rowClass}`}
          >
            <div className="w-[3ch] shrink-0 flex flex-row justify-center">{badge}</div>
            <span className="min-w-0 flex-1 truncate">{label}</span>
          </div>
        );
      })}
      {rule.rule}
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

/** Zen's header: the step's name and count, then a dot per step (done, here, to come). */
export function ZenHeader({
  step,
  total,
  label,
}: {
  readonly step: number;
  readonly total: number;
  readonly label: string;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const ascii = config.appearance.ascii;
  const [done, here, todo] = ascii ? ["*", "@", "o"] : ["\u25cf", "\u25c9", "\u25cb"];
  const dots = Array.from({ length: total }, (_, at) =>
    at < step ? done : at === step ? here : todo,
  ).join(" ");
  return (
    <div
      data-testid="onboarding-header"
      className={`flex flex-col shrink-0 border-b border-border ${px(1)}`}
    >
      <div className="flex flex-row">
        <span
          className={`${theme.typography.strong} text-accent truncate`}
        >{`${ascii ? "" : "\u25c6 "}${label}`}</span>
        <div className="flex-1" />
        <span className="text-subtle">{`${step + 1} of ${total}`}</span>
      </div>
      <span className="text-accent">{dots}</span>
    </div>
  );
}

/** Zen's footer: accent keys with muted meanings on one line, the ones that do not fit dropped from the end. */
export function ZenFooter({
  hints,
  width,
}: {
  readonly hints: string;
  readonly width: number;
}): ReactElement {
  const sep = ` ${useEnvironment().config.ui.hintSeparator.trim()} `;
  let used = 1; // the indent
  const shown = parseHints(hints).filter(([key, meaning]) => {
    const cells = key.length + 1 + meaning.length + (used > 1 ? sep.length : 0);
    if (used + cells > width) return false;
    used += cells;
    return true;
  });
  return (
    <div
      data-testid="onboarding-footer"
      className={`flex flex-row shrink-0 whitespace-pre border-t border-border ${px(1)}`}
    >
      {shown.map(([key, meaning], at) => (
        <div key={key} className="flex flex-row whitespace-pre">
          {at > 0 && <span className="text-subtle-low">{sep}</span>}
          <span className="text-accent">{key}</span>
          <span className="text-subtle">{` ${meaning}`}</span>
        </div>
      ))}
    </div>
  );
}

/** The Full wizard's top bar: the gem and step label on the left, Skip setup on the right. */
export function FullHeader({
  tight,
  label,
  skip,
}: {
  /** A short terminal keeps the bar to one row. */
  readonly tight: boolean;
  readonly label: string;
  readonly skip?:
    | {
        readonly label: string;
        readonly key: boolean;
        readonly onPress: () => void;
      }
    | undefined;
}): ReactElement {
  const { theme } = useEnvironment();
  const { headerRows, touch } = useMetrics();
  const rule = useBarRule("bottom");
  return (
    <div
      data-testid="onboarding-header"
      className={`flex flex-row shrink-0 items-center ${rule.frame} bg-surface ${px(2)} ${gap(1)}`}
      style={barBox(tight ? 1 : headerRows, touch)}
    >
      <GemMark rows={1} />
      <span className={`${theme.typography.strong} text-ink truncate`}>{label}</span>
      <div className="flex-1" />
      {skip !== undefined && (
        <Btn
          testId="onboarding-skip-all"
          variant="quiet"
          size="compact"
          label={skip.label}
          trailing={skip.key ? <Kbd keys="Esc" literal flat /> : undefined}
          onPress={skip.onPress}
        />
      )}
      {rule.rule}
    </div>
  );
}
