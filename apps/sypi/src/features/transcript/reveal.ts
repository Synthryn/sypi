import { useEffect, useRef, useState } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { useTicker } from "../ticker.ts";

/** Characters per second a reply is revealed at when it is not behind. */
const BASE_CPS = 90;
/** The reveal never lags the received text by more than about this long. */
const CATCH_UP_MS = 700;
const STEP_MS = 40;

/**
 * How many characters of `text` to show after `elapsedMs` more time, given that `shown` are showing.
 * Paced at `BASE_CPS`, but fast enough that a backlog clears within `CATCH_UP_MS`; a pair of UTF-16
 * units is never cut in the middle.
 */
export function nextReveal(text: string, shown: number, elapsedMs: number): number {
  const total = text.length;
  const behind = total - shown;
  if (behind <= 0) return total;
  const perSecond = Math.max(BASE_CPS, (behind * 1000) / CATCH_UP_MS);
  let next = Math.min(total, shown + Math.max(1, Math.ceil((perSecond * elapsedMs) / 1000)));
  const last = text.charCodeAt(next - 1);
  if (next < total && last >= 0xd800 && last <= 0xdbff) next += 1;
  return next;
}

/**
 * The part of a streaming reply to draw. With `progress.smoothStreaming` on, text that arrives in
 * bursts is revealed at an even pace; the received text is never changed, only how much of it the view
 * shows. Reduced motion, a zero `ui.motionScale` and a reply that has finished show everything at once.
 */
export function useRevealedText(text: string, streaming: boolean): string {
  const { config } = useEnvironment();
  const active =
    streaming &&
    config.progress.smoothStreaming &&
    !config.progress.reduceMotion &&
    config.ui.motionScale > 0;
  const [shown, setShown] = useState(text.length);
  const last = useRef(Date.now());
  const tick = useTicker(active && shown < text.length, STEP_MS);
  useEffect(() => {
    if (!active) {
      setShown(text.length);
      return;
    }
    const now = Date.now();
    // Capped: after a pause the first step must not count the idle time and show a burst at once.
    const elapsed = Math.min(2 * STEP_MS, Math.max(STEP_MS, now - last.current));
    last.current = now;
    setShown((current) => nextReveal(text, Math.min(current, text.length), elapsed));
    // The text is read on each tick; a delta alone does not need a step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, active]);
  return active ? text.slice(0, Math.min(shown, text.length)) : text;
}
