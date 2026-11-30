import type { ReactElement } from "react";
import type { GoalView } from "../../runtime/control.ts";
import { useStore } from "../../state/store.ts";
import { type Store } from "../../state/create-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { Card } from "../../ui/surfaces.tsx";
import { COLOR_CLASS } from "../todos/view.tsx";
import { fill } from "../todos/model.ts";

/** What the card's buttons do; the feature owns them so the slash command shares them. */
export interface GoalCommands {
  resume(): void;
  pause(): void;
}

/** The goal's progress text: the configured wording for a known or unknown total. */
export function progressText(
  goal: GoalView,
  settings: { stepsLabel: string; progressLabel: string },
): string {
  return goal.total === undefined
    ? fill(settings.stepsLabel, { step: goal.step })
    : fill(settings.progressLabel, { step: goal.step, total: goal.total });
}

/** `tool`-less card of the session's goal: status, objective, progress and its buttons. */
export function GoalCard({
  store,
  commands,
}: {
  readonly store: Store<GoalView | undefined>;
  readonly commands: GoalCommands;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const goal = useStore(store, (value) => value);
  const { goal: settings } = config;
  if (!settings.enabled || goal === undefined) return null;
  const { gap } = theme.spacing[config.density];
  const color = COLOR_CLASS[settings.colors[goal.status]];
  const bar = settings.bar;
  const filled =
    goal.total === undefined || goal.total <= 0
      ? 0
      : Math.round((Math.min(goal.step, goal.total) / goal.total) * bar.width);
  const progress = progressText(goal, settings);
  const button =
    goal.status === "paused" ? "resume" : goal.status === "active" ? "pause" : undefined;
  return (
    <Card compact={config.density === "compact"} className={theme.typography.chrome}>
      <div className={`flex flex-row ${gap}`}>
        <span className={color}>{settings.glyphs[goal.status]}</span>
        <span className={`${theme.typography.headline} text-ink`}>{settings.title}</span>
        <span className={`flex-1 min-w-0 truncate ${color}`}>{settings.labels[goal.status]}</span>
      </div>
      <p className="text-ink break-words">{goal.objective}</p>
      {goal.total !== undefined && bar.width > 0 && (
        <span className={color}>
          {bar.filled.repeat(filled) + bar.empty.repeat(bar.width - filled)}
        </span>
      )}
      {progress !== "" && <span className="text-subtle">{progress}</span>}
      {settings.showNote && goal.note !== undefined && goal.note !== "" && (
        <p className="text-subtle break-words">{goal.note}</p>
      )}
      {button !== undefined && (
        <div className="flex flex-row">
          <Button
            label={button === "resume" ? settings.resumeLabel : settings.pauseLabel}
            variant={button === "resume" ? "primary" : "secondary"}
            onPress={() => (button === "resume" ? commands.resume() : commands.pause())}
          />
        </div>
      )}
    </Card>
  );
}
