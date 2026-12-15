import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";

const ASCII_ONLY = /^[\x20-\x7e]*$/u;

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
  const barFull = ascii && !ASCII_ONLY.test(config.replay.barFull) ? "#" : config.replay.barFull;
  const barEmpty = ascii && !ASCII_ONLY.test(config.replay.barEmpty) ? "-" : config.replay.barEmpty;
  const filled = ms <= 0 || longest <= 0 ? 0 : Math.max(1, Math.round((ms / longest) * width));
  return (
    <div className={`flex flex-row shrink-0 ${theme.typography.mono}`}>
      <span className={tone}>{barFull.repeat(filled)}</span>
      <span className="text-subtle">{barEmpty.repeat(width - filled)}</span>
    </div>
  );
}
