import { useContext, type ReactElement, type ReactNode } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Button, type ButtonProps } from "../../ui/button.tsx";
import { Chip, type Tone } from "../../ui/surfaces.tsx";
import { testIdKey } from "../../ui/test-id.ts";
import { Refocus } from "../../ui/page-focus.ts";
import { Rounded } from "../../ui/rounded.tsx";
import { gapY } from "../../ui/space.ts";
import { wrapRows } from "../page-shell.tsx";

/** A regular button of the flow; pressing it runs `onPress`, then gives the focus back to the key field. */
export function Btn(props: ButtonProps): ReactElement {
  return <Button size="regular" refocus {...props} />;
}

/** Progress dots, one per step: passed, current and coming each have their own marker. */
export function StepDots({
  step,
  total,
}: {
  readonly step: number;
  readonly total: number;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  return (
    <div className="flex flex-row gap-1">
      {Array.from({ length: total }, (_, at) => (
        <span key={at} className={at <= step ? "text-accent" : "text-subtle"}>
          {at < step ? text["dotDone"] : at === step ? text["dotCurrent"] : text["dotTodo"]}
        </span>
      ))}
    </div>
  );
}

/** How much each starter lets run without asking, as a chip tone. */
export const RISK_TONE: Readonly<Record<string, Tone>> = {
  none: "success",
  General: "warning",
  Review: "success",
  Planning: "info",
};

/** A choice drawn as a card: marker, title and description, ringed in the accent when chosen. */
export function OptionCard({
  chosen,
  title,
  description,
  detail,
  aside,
  chip,
  dense = false,
  testId,
  onPress,
}: {
  readonly chosen: boolean;
  /** No padding above and below, for a list that must fit a short window. */
  readonly dense?: boolean;
  /** `onboarding-<thing>-<key>`; defaults to the title. */
  readonly testId?: string;
  readonly title: string;
  readonly description?: string | undefined;
  /** A second, quieter line: who it is for. */
  readonly detail?: string | undefined;
  /** Quiet text at the end of the title's line. */
  readonly aside?: string | undefined;
  /** A badge beside the title, toned by how much it asks for. */
  readonly chip?: { readonly text: string; readonly tone: Tone } | undefined;
  readonly onPress: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const refocus = useContext(Refocus);
  const text = config.onboarding.text;
  const look = chosen ? "bg-selected" : "bg-surface hover:bg-raised";
  return (
    <div
      data-testid={testId ?? `onboarding-option-${testIdKey(title)}`}
      className={`flex flex-row items-start gap-2 px-2 ${dense ? "" : "py-row-1"} text-left ${look} rounded-card`}
      // A pointer handler, not `onClick`: a clickable row takes focus, and the arrows already choose rows.
      onPointerDown={() => {
        onPress();
        refocus();
      }}
    >
      <span className={chosen ? "text-accent" : "text-subtle"}>
        {chosen ? text["optionOn"] : text["optionOff"]}
      </span>
      <div className="flex flex-col flex-1 min-w-0">
        <div className="flex flex-row items-center gap-2">
          <span className={`${theme.typography.strong} ${chosen ? "text-accent" : "text-ink"}`}>
            {title}
          </span>
          {chip !== undefined && <Chip text={chip.text} tone={chip.tone} />}
        </div>
        {description !== undefined && <span className="text-ink break-words">{description}</span>}
        {detail !== undefined && <span className="text-subtle break-words">{detail}</span>}
      </div>
      {aside !== undefined && <span className="text-subtle shrink-0">{aside}</span>}
    </div>
  );
}

/** A heading with the rows under it, for the lists of the grants and import steps. */
export function Panel({
  heading,
  children,
}: {
  readonly heading?: string | undefined;
  readonly children: ReactNode;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <Rounded
      fill="bg-surface"
      radius="rounded-card"
      pad="px-2 py-row-1"
      cellPad="px-1"
      className="flex flex-col shrink-0"
    >
      {heading !== undefined && (
        <span className={`${theme.typography.strong} text-ink`}>{heading}</span>
      )}
      {children}
    </Rounded>
  );
}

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
  const text = useEnvironment().config.onboarding.text;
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
        return (
          <OptionCard
            key={starter}
            testId={`onboarding-starter-${starter}`}
            chosen={at === choice}
            dense={starterFit === "titles"}
            title={text[`starter${key}Label`] ?? ""}
            chip={{
              text: text[`starter${key}Risk`] ?? "",
              tone: RISK_TONE[starter] ?? "neutral",
            }}
            description={open ? text[`starter${key}Summary`] : undefined}
            detail={starterFit === "summary" || !open ? undefined : text[`starter${key}Detail`]}
            onPress={() => onChoose(at)}
          />
        );
      })}
    </div>
  );
}
