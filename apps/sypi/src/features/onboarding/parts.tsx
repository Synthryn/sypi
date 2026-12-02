import { useContext, type ReactElement, type ReactNode } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Button, type ButtonProps } from "../../ui/button.tsx";
import { testIdKey } from "../../ui/test-id.ts";
import { Refocus, Reveal } from "../ui.tsx";

export { Refocus };

/** A regular button of the flow; pressing it runs `onPress`, then gives the focus back to the key field. */
export function Btn({ onPress, ...rest }: ButtonProps): ReactElement {
  const refocus = useContext(Refocus);
  const reveal = useContext(Reveal);
  return (
    <Button
      size="regular"
      onFocus={(event) => reveal(event.target)}
      {...rest}
      onPress={() => {
        onPress();
        refocus();
      }}
    />
  );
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

/** A choice drawn as a card: marker, title and description, ringed in the accent when chosen. */
export function OptionCard({
  chosen,
  title,
  description,
  testId,
  onPress,
}: {
  readonly chosen: boolean;
  /** `onboarding-<thing>-<key>`; defaults to the title. */
  readonly testId?: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly onPress: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const refocus = useContext(Refocus);
  const text = config.onboarding.text;
  const look = chosen ? "bg-selected" : "bg-surface hover:bg-raised";
  return (
    <div
      data-testid={testId ?? `onboarding-option-${testIdKey(title)}`}
      className={`flex flex-row items-start gap-2 px-2 py-[16px] text-left ${look} ${theme.radius.card}`}
      onClick={() => {
        onPress();
        refocus();
      }}
    >
      <span className={chosen ? "text-accent" : "text-subtle"}>
        {chosen ? text["optionOn"] : text["optionOff"]}
      </span>
      <div className="flex flex-col flex-1 min-w-0">
        <span className={`${theme.typography.strong} ${chosen ? "text-accent" : "text-ink"}`}>
          {title}
        </span>
        {description !== undefined && (
          <span className="text-subtle break-words">{description}</span>
        )}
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
    <div className={`flex flex-col px-2 py-[16px] bg-surface ${theme.radius.card}`}>
      {heading !== undefined && (
        <span className={`${theme.typography.strong} text-ink`}>{heading}</span>
      )}
      {children}
    </div>
  );
}
