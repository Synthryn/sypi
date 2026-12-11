import { useContext, useEffect, useRef, type ReactElement } from "react";
import { Separator, type DirectHandle } from "sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { Refocus, Reveal } from "../../ui/page-focus.ts";
import { testIdKey } from "../../ui/test-id.ts";
import type { OnboardingPage, ThemeChoice } from "./page.ts";

/** One theme as a single row: marker and name, tinted when it is the one previewed. */
function ThemeRow({
  theme,
  chosen,
  onPress,
}: {
  readonly theme: ThemeChoice;
  readonly chosen: boolean;
  readonly onPress: () => void;
}): ReactElement {
  const { config, theme: look } = useEnvironment();
  const text = config.onboarding.text;
  const refocus = useContext(Refocus);
  const reveal = useContext(Reveal);
  const node = useRef<DirectHandle>(null);
  useEffect(() => {
    if (chosen && node.current !== null) reveal(node.current);
  }, [chosen, reveal]);
  return (
    <div
      ref={node}
      data-testid={`onboarding-theme-${testIdKey(theme.id)}`}
      className={`flex flex-row gap-1 px-1 rounded-field ${chosen ? "bg-selected" : "hover:bg-raised"}`}
      // A pointer handler, not `onClick`: a clickable row takes focus, and the arrows already choose rows.
      onPointerDown={() => {
        onPress();
        refocus();
      }}
    >
      <span className={`shrink-0 ${chosen ? "text-accent" : "text-subtle"}`}>
        {chosen ? text["optionOn"] : text["optionOff"]}
      </span>
      <span
        className={`flex-1 min-w-0 truncate ${chosen ? `${look.typography.strong} text-accent` : "text-ink"}`}
      >
        {theme.name}
      </span>
    </div>
  );
}

/** The theme step's list: dark themes on the left, light on the right, a rule between them. */
export function ThemeColumns({
  page,
  current,
}: {
  readonly page: OnboardingPage;
  readonly current: string | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.onboarding.text;
  const [dark, light] = page.themeColumns();
  const column = (heading: string, themes: readonly ThemeChoice[]): ReactElement => (
    <div className="flex flex-col flex-1 min-w-0">
      <span className={`px-1 text-subtle ${theme.typography.strong}`}>{heading}</span>
      {themes.map((choice) => (
        <ThemeRow
          key={choice.id}
          theme={choice}
          chosen={choice.id === current}
          onPress={() => page.selectTheme(choice.id)}
        />
      ))}
    </div>
  );
  return (
    <div data-testid="onboarding-theme-columns" className="flex flex-row gap-1">
      {column(text["themeDarkHeading"] ?? "", dark)}
      <Separator orientation="vertical" />
      {column(text["themeLightHeading"] ?? "", light)}
    </div>
  );
}
