import { useEffect, useState } from "react";
import { useEnvironment as useTerminal } from "sytui";
import { GemMark } from "../../shell/gem-mark.tsx";
import { mix } from "../../theme/color.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { curve, lerpCells, useTransition } from "../../ui/motion.ts";

/** The longest the welcome waits for the terminal to report what it draws. */
const PROBE_GRACE_MS = 2500;
/** The progress where the art has finished moving; the curve's tail after it changes nothing on screen. */
const SETTLED = 0.9;

const span = (p: number, from: number, to: number): number =>
  Math.min(1, Math.max(0, (p - from) / (to - from)));

/** The welcome step's animation: the mark springs in, a rule draws under the title, the words fade up. */
export interface Intro {
  /** 0-1 through the animation; 1 once it has played, was skipped or is switched off. */
  readonly p: number;
  /** Any key (or a click) ends it at once; true when this did something. */
  skip(): boolean;
}

/** Whether the terminal has answered the graphics probe; true with no terminal at all (a unit-test render). */
function useProbed(): boolean {
  try {
    return useTerminal().graphics.renderer.confidence === "observed";
  } catch {
    return true;
  }
}

/** `introMs` of motion on the first draw; reduced motion and 0 ms show the finished welcome. */
export function useIntro(): Intro {
  const { config } = useEnvironment();
  const ms = config.progress.reduceMotion ? 0 : config.onboarding.introMs;
  const [skipped, setSkipped] = useState(false);
  // Frames drawn back to back keep the terminal's probe replies (does it draw images?) from being
  // read, and the whole session then stays on cells: the first draw is held until the terminal
  // has answered, or a moment has passed on one that never will.
  const answered = useProbed();
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), PROBE_GRACE_MS);
    return () => clearTimeout(timer);
  }, []);
  const go = ms <= 0 || skipped || answered || waited;
  const p = useTransition(go ? 1 : 0, skipped ? 0 : ms, "in-out", ms > 0 ? 0 : 1);
  return {
    p,
    skip() {
      // A key once the art looks finished is the user's: swallowing it would show nothing at all.
      if (p >= SETTLED || skipped) return false;
      setSkipped(true);
      return go; // a key pressed while the first draw is still held is the user's, not the animation's
    },
  };
}

/** The welcome's mark, rule, title and words at progress `p` of the intro. */
export function WelcomeArt({
  p,
  markRows,
  title,
  body,
}: {
  readonly p: number;
  /** Rows the mark grows to. */
  readonly markRows: number;
  readonly title: string;
  readonly body: string;
}) {
  const { theme } = useEnvironment();
  const { ink, subtle, accent, raised } = theme.colors;
  const arrived = curve("out", span(p, 0.2, 0.6));
  const said = curve("out", span(p, 0.5, SETTLED));
  const rows =
    p >= 1 ? markRows : Math.max(1, lerpCells(1, markRows, curve("spring", span(p, 0, 0.5))));
  return (
    <div className="flex flex-col items-center">
      <GemMark rows={rows} />
      <div style={{ paddingTop: `${p >= 1 ? 0 : lerpCells(2, 0, arrived)}rem` }}>
        <span
          className={`${theme.typography.title} ${theme.typography.strong}`}
          style={{ color: mix(ink, raised, arrived) }}
        >
          {title}
        </span>
      </div>
      <span style={{ color: accent }}>
        {"\u2501".repeat(lerpCells(0, 24, curve("in-out", span(p, 0.25, 0.75))))}
      </span>
      <span className="text-center break-words" style={{ color: mix(subtle, raised, said) }}>
        {body}
      </span>
    </div>
  );
}
