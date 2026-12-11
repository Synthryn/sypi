import type { ReactElement } from "react";
import { sendableKeys } from "../../actions/legacy-keys.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Chip } from "../../ui/surfaces.tsx";
import { gapY } from "../../ui/space.ts";
import { chordLabel } from "../cheatsheet/model.ts";
import { useEnhancedKeys } from "../environment/host.ts";
import type { OnboardingPage } from "./page.ts";
import { Panel } from "./parts.tsx";

/** The key basics step: a few titled groups of actions with their current keys, then where the rest live. */
export function KeyBasics({
  page,
  columns,
  tight,
}: {
  readonly page: OnboardingPage;
  /** The card's inner width, for the title column. */
  readonly columns: number;
  readonly tight: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const enhanced = useEnhancedKeys();
  const text = config.onboarding.text;
  const groups = page.keyGroups();
  const longest = Math.max(
    0,
    ...groups.flatMap((group) => group.actions.map((a) => a.title.length)),
  );
  const labelWidth = Math.min(longest + 2, Math.max(10, columns - 20));
  return (
    <Panel>
      <div className={`flex flex-col ${gapY(tight ? 0 : 1)}`}>
        {groups.map((group, at) => (
          <div key={at} data-testid={`onboarding-key-group-${at}`} className="flex flex-col">
            {group.title !== "" && (
              <span className={`text-subtle ${theme.typography.strong}`}>{group.title}</span>
            )}
            {group.actions.map((action) => {
              const key = sendableKeys(action.keys, enhanced)[0];
              return (
                <div
                  key={action.id}
                  data-testid={`onboarding-key-${action.id}`}
                  className="flex flex-row items-center gap-2"
                >
                  <span className="shrink-0 truncate text-ink" style={{ width: `${labelWidth}ch` }}>
                    {action.title}
                  </span>
                  {key !== undefined ? (
                    <Chip tone="info" text={chordLabel(key)} />
                  ) : action.slash[0] !== undefined ? (
                    <Chip tone="info" text={`${config.composer.slashPrefix}${action.slash[0]}`} />
                  ) : (
                    <span className="text-subtle">{text["noKey"] ?? ""}</span>
                  )}
                </div>
              );
            })}
          </div>
        ))}
        {text["keysMore"] !== "" && <span className="text-subtle">{text["keysMore"]}</span>}
      </div>
    </Panel>
  );
}
