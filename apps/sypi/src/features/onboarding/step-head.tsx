import type { ReactElement } from "react";
import { fill } from "../../text/template.ts";
import { useShortcut } from "../../ui/shortcut.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Chip, gap, gapY } from "../../ui/index.ts";
import { WelcomeArt } from "./intro.tsx";

/** A step's title with its picked-count chip (import), then its text. */
export function StepHead({
  id,
  badge,
  airy,
}: {
  readonly id: string;
  readonly badge: number;
  /** A blank row between title and text. */
  readonly airy: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.onboarding.text;
  // "/" lists the commands too, where no chord is bound.
  const commands = useShortcut("palette.open") ?? "/";
  return (
    <div className={`flex flex-col items-start ${airy ? gapY(1) : ""}`}>
      <div className={`flex flex-row items-center ${gap(1)}`}>
        <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
          {text[`${id}Title`] ?? id}
        </span>
        {badge > 0 && (
          <Chip tone="accent" text={fill(text["importPickedChip"] ?? "", { count: badge })} />
        )}
      </div>
      <span className="text-subtle break-words">{fill(text[`${id}Body`] ?? "", { commands })}</span>
    </div>
  );
}

export function WelcomeSlot({
  p,
  screenRows,
}: {
  readonly p: number;
  readonly screenRows: number;
}): ReactElement {
  const text = useEnvironment().config.onboarding.text;
  return (
    <div className="flex flex-col flex-1 min-h-0 justify-center">
      <WelcomeArt
        p={p}
        markRows={3}
        artRows={screenRows >= 32 ? Math.min(14, screenRows - 24) : 0}
        title={text["welcomeTitle"] ?? "Welcome"}
        lead={text["welcomeBody"] ?? ""}
        note={text["welcomeTime"] ?? ""}
      />
    </div>
  );
}
