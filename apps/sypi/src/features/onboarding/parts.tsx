import { useContext, type ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { ListRow } from "../../ui/list.tsx";
import { Refocus } from "../../ui/page-focus.ts";
import { gap, gapY, py } from "../../ui/space.ts";
import { Chip, type Tone } from "../../ui/surfaces.tsx";
import { wrapRows } from "../page-shell.tsx";

/** How much each starter lets run without asking, as a chip tone. */
export const RISK_TONE: Readonly<Record<string, Tone>> = {
  none: "success",
  General: "warning",
  Review: "success",
  Planning: "info",
};

const startKey = (starter: string, firstRun: boolean): string =>
  starter === "none" ? (firstRun ? "Import" : "None") : starter;

/** Starter cards sized to fit the viewport without scrolling. */
export function StarterCards({
  starters,
  choice,
  firstRun,
  tight,
  listRows,
  contentColumns,
  onChoose,
}: {
  readonly starters: readonly string[];
  readonly choice: number;
  readonly firstRun: boolean;
  readonly tight: boolean;
  readonly listRows: number;
  readonly contentColumns: number;
  readonly onChoose: (at: number) => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.onboarding.text;
  const refocus = useContext(Refocus);
  const lines = (copy: string | undefined): number =>
    wrapRows(copy ?? "", contentColumns - 10).length;
  const starterGap = tight ? 0 : 1;
  const starterFit =
    (["full", "summary", "titles"] as const).find((fit) => {
      const rows = starters.reduce((sum, starter, at) => {
        const key = startKey(starter, firstRun);
        const open = fit !== "titles" || at === choice;
        return (
          sum +
          (fit === "titles" ? 1 : 3) +
          (open ? lines(text[`starter${key}Summary`]) : 0) +
          (fit === "full" || (open && fit === "titles") ? lines(text[`starter${key}Detail`]) : 0)
        );
      }, 0);
      return rows + starterGap * (starters.length - 1) <= listRows;
    }) ?? "titles";
  return (
    <div className={`flex flex-col ${gapY(starterGap)}`}>
      {starters.map((starter, at) => {
        const key = startKey(starter, firstRun);
        const open = starterFit !== "titles" || at === choice;
        const chosen = at === choice;
        const description = open ? text[`starter${key}Summary`] : undefined;
        const detail = starterFit === "summary" || !open ? undefined : text[`starter${key}Detail`];
        const title = text[`starter${key}Label`] ?? "";
        return (
          <ListRow
            key={starter}
            testId={`onboarding-starter-${starter}`}
            title={title}
            plain="inset"
            selected={chosen}
            tabStop={false}
            className={`${starterFit === "titles" ? "" : py(1)} ${chosen ? "" : "bg-surface"}`}
            onPress={() => {
              onChoose(at);
              refocus();
            }}
          >
            <div className={`flex flex-row flex-1 min-w-0 items-start ${gap(1)}`}>
              <span className={chosen ? "text-primary" : "text-subtle"}>
                {chosen ? text["optionOn"] : text["optionOff"]}
              </span>
              <div className="flex flex-col flex-1 min-w-0">
                <div className={`flex flex-row items-center ${gap(1)}`}>
                  <span
                    className={`${theme.typography.strong} ${chosen ? "text-primary" : "text-ink"}`}
                  >
                    {title}
                  </span>
                  <Chip
                    text={text[`starter${key}Risk`] ?? ""}
                    tone={RISK_TONE[starter] ?? "neutral"}
                  />
                </div>
                {description !== undefined && (
                  <span className="text-ink break-words">{description}</span>
                )}
                {detail !== undefined && <span className="text-subtle break-words">{detail}</span>}
              </div>
            </div>
          </ListRow>
        );
      })}
    </div>
  );
}
