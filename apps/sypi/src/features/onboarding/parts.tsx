import { useContext, type ReactElement, type ReactNode } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Button, type ButtonProps } from "../../ui/button.tsx";
import { Chip, type Tone } from "../../ui/surfaces.tsx";
import { testIdKey } from "../../ui/test-id.ts";
import { Refocus } from "../../ui/page-focus.ts";
import { Rounded } from "../../ui/rounded.tsx";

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
