import { useEffect, useRef, useState } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { onStreamFrame, STREAM_MS } from "../../state/frame.ts";

/** Characters per second a reply is revealed at when it is not behind. */
const BASE_CPS = 90;
/** The reveal never lags the received text by more than about this long. */
const CATCH_UP_MS = 700;
/** Text held for its line to end shows after this long without new text. */
const IDLE_MS = 500;
/** An unfinished line longer than this shows without waiting for its end. */
const LONG_LINE = 160;

const FENCE = /^\s*(```|~~~)/u;
const TABLE_ROW = /^\s*\|/u;

/**
 * How much of a still-streaming `text` is ready to draw: whole lines, so markup is not redrawn in
 * half. A table still growing is held back; a long unfinished line shows up to its last space, in
 * batches of `LONG_LINE`. A first line shows as it arrives, so a reply never starts blank.
 */
export function committedLength(text: string): number {
  let end = text.lastIndexOf("\n") + 1;
  const tail = text.slice(end);
  if (end === 0) return TABLE_ROW.test(tail) ? 0 : text.length;
  const lines = text.slice(0, end - 1).split("\n");
  const fenced = lines.filter((line) => FENCE.test(line)).length % 2 === 1;
  if (!fenced && TABLE_ROW.test(lines.at(-1) ?? "")) {
    for (let i = lines.length - 1; i >= 0 && TABLE_ROW.test(lines[i] as string); i--)
      end -= (lines[i] as string).length + 1;
    return end;
  }
  if (TABLE_ROW.test(tail)) return end;
  const batch = tail.length - (tail.length % LONG_LINE);
  if (batch === 0) return end;
  const space = tail.lastIndexOf(" ", batch);
  return end + (space > 0 ? space + 1 : batch);
}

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
 * The part of a streaming reply to draw: its committed lines (`committedLength`). With
 * `progress.smoothStreaming` on, lines that arrive in bursts appear at an even pace, several at
 * once when behind. Reduced motion, a zero `ui.motionScale` and a reply that has finished do not pace.
 */
export function useRevealedText(text: string, streaming: boolean): string {
  const { config } = useEnvironment();
  const active =
    streaming &&
    config.progress.smoothStreaming &&
    !config.progress.reduceMotion &&
    config.ui.motionScale > 0;
  const [settled, setSettled] = useState("");
  useEffect(() => {
    if (!streaming) return undefined;
    const timer = setTimeout(() => setSettled(text), IDLE_MS);
    return () => clearTimeout(timer);
  }, [text, streaming]);
  const ready = !streaming || settled === text ? text : text.slice(0, committedLength(text));
  const [shown, setShown] = useState(ready.length);
  const last = useRef(Date.now());
  useEffect(() => {
    if (!active) {
      setShown(ready.length);
      return undefined;
    }
    if (shown >= ready.length) return undefined;
    return onStreamFrame(() => {
      const now = Date.now();
      // Capped: after a pause the first step must not count the idle time and show a burst at once.
      const elapsed = Math.min(2 * STREAM_MS, Math.max(STREAM_MS, now - last.current));
      last.current = now;
      const next = nextReveal(ready, shown, elapsed);
      const line = ready.indexOf("\n", next - 1);
      setShown(line < 0 ? ready.length : line + 1);
    });
  }, [ready, shown, active]);
  const next = active ? ready.slice(0, Math.min(shown, ready.length)) : ready;
  // What a pause showed stays: the next delta only holds back text not yet drawn.
  const drawn = useRef("");
  const kept =
    streaming && drawn.current.length > next.length && text.startsWith(drawn.current)
      ? drawn.current
      : next;
  drawn.current = kept;
  return kept;
}
