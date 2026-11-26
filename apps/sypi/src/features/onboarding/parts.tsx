import { createContext, useContext, type ReactElement, type ReactNode } from "react";
import { useEnvironment } from "../../theme/context.tsx";

/** Gives the flow's key field the focus back, so keys keep working after a click. */
export const Refocus = createContext<() => void>(() => undefined);

const BUTTONS = {
  primary: "px-3 bg-accent text-on-accent font-semibold",
  secondary: "px-3 bg-raised text-ink",
  ghost: "px-2 text-subtle",
} as const;

/** A button of the flow: primary, secondary or a quiet ghost; pressing it runs `onPress`, then refocuses. */
export function Btn({
  kind,
  onPress,
  children,
}: {
  readonly kind: keyof typeof BUTTONS;
  readonly onPress: () => void;
  readonly children: ReactNode;
}): ReactElement {
  const { theme } = useEnvironment();
  const refocus = useContext(Refocus);
  return (
    <button
      className={`${BUTTONS[kind]} ${theme.radius.control}`}
      onClick={() => {
        onPress();
        refocus();
      }}
    >
      {children}
    </button>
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
  onPress,
}: {
  readonly chosen: boolean;
  readonly title: string;
  readonly description?: string | undefined;
  readonly onPress: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const refocus = useContext(Refocus);
  const text = config.onboarding.text;
  const ring = chosen ? "border-accent bg-raised" : "border-border bg-surface";
  return (
    <div
      className={`flex flex-row items-start gap-2 px-2 border text-left ${ring} ${theme.radius.card}`}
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
    <div className={`flex flex-col px-2 border border-border bg-raised ${theme.radius.card}`}>
      {heading !== undefined && (
        <span className={`${theme.typography.strong} text-accent`}>{heading}</span>
      )}
      {children}
    </div>
  );
}
