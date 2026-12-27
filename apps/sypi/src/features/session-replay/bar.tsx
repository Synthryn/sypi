import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { asciiGlyph } from "./present.ts";

/** A bar `width` cells wide: filled in `tone` in proportion to `ms` against the longest call, the rest muted. */
export function Bar({
  ms,
  longest,
  width,
  tone,
}: {
  readonly ms: number;
  readonly longest: number;
  readonly width: number;
  readonly tone: string;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ascii = config.appearance.ascii;
  const barFull = asciiGlyph(config.replay.barFull, ascii, "#");
  const barEmpty = asciiGlyph(config.replay.barEmpty, ascii, "-");
  const filled = ms <= 0 || longest <= 0 ? 0 : Math.max(1, Math.round((ms / longest) * width));
  return (
    <div className="flex flex-row shrink-0">
      <span className={`${theme.typography.mono} ${tone}`}>{barFull.repeat(filled)}</span>
      <span className={`${theme.typography.mono} text-subtle`}>
        {barEmpty.repeat(width - filled)}
      </span>
    </div>
  );
}
