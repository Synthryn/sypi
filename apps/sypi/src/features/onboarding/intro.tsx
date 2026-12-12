import { useEffect, useState } from "react";
import { useEnvironment as useTerminal } from "sytui";
import { GemMark } from "../../shell/gem-mark.tsx";
import { mix } from "../../theme/color.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { curve, lerpCells, useTransition } from "../../ui/motion.ts";

/** The longest the welcome waits for the terminal to report what it draws. */
const PROBE_GRACE_MS = 2500;
const span = (p: number, from: number, to: number): number =>
  Math.min(1, Math.max(0, (p - from) / (to - from)));

/** The welcome step's animation: on a fixed layout, the title and words fade up and a rule draws out under the title. */
export interface Intro {
  /** 0-1 through the animation; 1 once it has played, was ended or is switched off. */
  readonly p: number;
  /** Ends the animation at once; the key or click that ended it still does its own thing too. */
  end(): void;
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
  const [ended, setEnded] = useState(false);
  // Frames drawn back to back keep the terminal's probe replies (does it draw images?) from being
  // read, and the whole session then stays on cells: the first draw is held until the terminal
  // has answered, or a moment has passed on one that never will.
  const answered = useProbed();
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    // Nothing to wait for once the terminal answered or there is no motion to hold back.
    if (ms <= 0 || answered) return undefined;
    const timer = setTimeout(() => setWaited(true), PROBE_GRACE_MS);
    return () => clearTimeout(timer);
  }, [ms, answered]);
  const go = ms <= 0 || ended || answered || waited;
  const p = useTransition(go ? 1 : 0, ended ? 0 : ms, "out", ms > 0 ? 0 : 1);
  return {
    p,
    end() {
      if (p < 1) setEnded(true);
    },
  };
}

/**
 * The welcome's mark, title, rule and words at progress `p` of the intro. Nothing changes size or
 * place while it plays: the mark is drawn once at its full size and only colours and the rule's
 * length move, so a frame never shifts the rows around it or redraws the picture.
 */
export function WelcomeArt({
  p,
  markRows,
  title,
  body,
}: {
  readonly p: number;
  /** Rows the mark takes. */
  readonly markRows: number;
  readonly title: string;
  readonly body: string;
}) {
  const { theme } = useEnvironment();
  const { ink, subtle, accent, raised } = theme.colors;
  const named = curve("out", span(p, 0, 0.5));
  const ruled = curve("in-out", span(p, 0.15, 0.75));
  const said = curve("out", span(p, 0.4, 1));
  // The rule grows out from the middle by whole cells on both sides, so it stays centred.
  const half = Math.round(lerpCells(0, 12, ruled));
  return (
    <div className="flex flex-col items-center">
      <GemMark rows={markRows} />
      <span
        className={`${theme.typography.title} ${theme.typography.strong}`}
        style={{ color: mix(ink, raised, named) }}
      >
        {title}
      </span>
      <span style={{ color: accent }}>{"\u2501".repeat(half * 2) || " "}</span>
      <span className="text-center break-words" style={{ color: mix(subtle, raised, said) }}>
        {body}
      </span>
    </div>
  );
}
