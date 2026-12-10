import type { ReactElement } from "react";
import type { GoalView } from "../../runtime/control.ts";
import { useStore } from "../../state/store.ts";
import { type Store } from "../../state/create-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { Card } from "../../ui/surfaces.tsx";
import { COLOR_CLASS } from "../todos/view.tsx";
import { metaText, offered, spendText } from "./model.ts";
import { Capped, LESS_ONE_CELL } from "../../ui/rounded.tsx";

/** What the card's buttons do; the feature owns them so the slash command and keys share them. */
export interface GoalCommands {
  resume(): void;
  pause(): void;
  complete(): void;
}

/** Card of the session's goal: status, objective, budget, time, latest note and its buttons. */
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
  const { touch } = useMetrics();
  if (!settings.enabled || goal === undefined) return null;
  const { gap } = theme.spacing[config.density];
  const color = COLOR_CLASS[settings.colors[goal.status]];
  const bar = settings.bar;
  const filled =
    goal.tokenBudget === undefined || goal.tokenBudget <= 0
      ? 0
      : Math.round((Math.min(goal.tokensUsed, goal.tokenBudget) / goal.tokenBudget) * bar.width);
  const buttons = offered(goal.status);
  return (
    // The inset the todos panel keeps in the sidebar, so the card does not sit edge to edge.
    <div className="flex flex-col px-1">
      <Card compact={config.density === "compact" && !touch} className={theme.typography.chrome}>
        <div className={`flex flex-row items-center ${gap}`}>
          <span className={color}>{settings.glyphs[goal.status]}</span>
          <span className={`${theme.typography.headline} text-ink`}>{settings.title}</span>
          <span className="flex-1" />
          <Capped
            fill="bg-surface"
            radius="rounded-chip"
            pad="px-chip-x"
            capPad={LESS_ONE_CELL["px-chip-x"] ?? "px-0"}
            className={`min-w-0 truncate ${theme.typography.footnote} ${color}`}
          >
            {settings.labels[goal.status]}
          </Capped>
        </div>
        <p className="text-ink break-words">{goal.objective}</p>
        {goal.tokenBudget !== undefined && bar.width > 0 && (
          <span className={color}>
            {bar.filled.repeat(filled) + bar.empty.repeat(bar.width - filled)}
          </span>
        )}
        <span className={`text-subtle break-words ${theme.typography.footnote}`}>
          {spendText(goal, settings)}
        </span>
        <span className={`text-subtle break-words ${theme.typography.footnote}`}>
          {metaText(goal, settings)}
        </span>
        {settings.showNote && goal.note !== undefined && goal.note !== "" && (
          <p className="text-subtle break-words">{goal.note}</p>
        )}
        {(buttons.toggle !== undefined || buttons.complete) && (
          <div className={`flex flex-row flex-wrap ${gap}`}>
            {buttons.toggle !== undefined && (
              <Button
                size="compact"
                label={buttons.toggle === "resume" ? settings.resumeLabel : settings.pauseLabel}
                variant={buttons.toggle === "resume" ? "primary" : "secondary"}
                onPress={() => (buttons.toggle === "resume" ? commands.resume() : commands.pause())}
              />
            )}
            {buttons.complete && (
              <Button
                size="compact"
                label={settings.completeLabel}
                variant="secondary"
                onPress={() => commands.complete()}
              />
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
