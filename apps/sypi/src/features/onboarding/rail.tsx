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
import { Button } from "../../ui/button.tsx";
import { ListRow } from "../../ui/list.tsx";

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

export function stepRailLabel(id: string, text: Readonly<Record<string, string>>): string {
  const short = SHORT_LABELS[id];
  if (short !== undefined) return short;
  return text[`${id}Title`] ?? id;
}

/** The wide-window step rail; finished steps can be clicked to jump back. */
export function StepRail({
  steps,
  current,
  onSelect,
  skipped = [],
}: {
  readonly skipped?: readonly string[];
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
      className={`flex flex-col shrink-0 w-[27ch] ${rule.frame} bg-surface overflow-y-auto pl-col-1 pr-col-1 ${py(1)} ${gapY(0)}`}
    >
      {steps.map((stepId, index) => {
        const isCurrent = index === current;
        const isDone = index < current;
        const isSkipped = isDone && skipped.includes(stepId);
        const label = stepRailLabel(stepId, text);
        const badge = isSkipped ? (
          <span className="text-subtle"> {ascii ? "-" : "–"} </span>
        ) : isDone ? (
          <span className={`bg-primary text-on-accent ${circle}`}> {doneGlyph} </span>
        ) : isCurrent ? (
          <span className={`text-primary bg-primary/25 ${circle}`}>{`(${index + 1})`}</span>
        ) : (
          <span className="text-subtle"> {index + 1} </span>
        );
        const rowClass = isCurrent ? "text-ink" : isDone ? "text-ink" : "text-subtle";
        return (
          // On cells the row below is a margin, so the selected fill covers only the text.
          <div
            key={`${index}:${stepId}`}
            aria-current={isCurrent ? "step" : undefined}
            className="cell:mb-row-1 flex flex-col shrink-0"
          >
            <ListRow
              testId={`onboarding-rail-${stepId}`}
              title={
                isDone ? `Go to step ${index + 1}: ${label}${isSkipped ? " (skipped)" : ""}` : label
              }
              plain="inset"
              selected={isCurrent}
              reveal={false}
              tabStop={false}
              className={`cell:h-[1rem] pixel:h-[2rem] ${theme.typography.chrome} ${rowClass}`}
              {...(isDone
                ? {
                    onPress: () => {
                      onSelect(index);
                      refocus();
                    },
                  }
                : {})}
            >
              <div className="w-[3ch] shrink-0 flex flex-row justify-center">{badge}</div>
              <span className="min-w-0 flex-1 truncate">{label}</span>
            </ListRow>
          </div>
        );
      })}
      {rule.rule}
    </nav>
  );
}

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
        <Button
          refocus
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
