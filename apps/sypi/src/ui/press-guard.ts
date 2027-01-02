import { useEffect, useState } from "react";
import { hearKeys } from "../actions/chord-hint.tsx";

/** Enter and Space press what has the focus; a chord and a function key can be bound to an answer. */
const mayAnswer = (chord: string): boolean =>
  chord === "enter" || chord === "space" || chord.includes("+") || /^f\d+$/u.test(chord);

/**
 * Calls `done` once `millis` have passed without such a key; each one meanwhile starts the wait
 * again, so a held Enter gets through nothing on a terminal that reports repeats as presses.
 * Returns the way to give up.
 */
export function afterQuiet(millis: number, done: () => void): () => void {
  const finish = (): void => {
    stop();
    done();
  };
  let timer = setTimeout(finish, millis);
  const unheard = hearKeys((chord) => {
    if (!mayAnswer(chord)) return;
    clearTimeout(timer);
    timer = setTimeout(finish, millis);
  });
  const stop = (): void => {
    clearTimeout(timer);
    unheard();
  };
  return stop;
}

/**
 * False until the card has been up for `millis` with the accepting keys quiet, so keys meant for
 * the composer answer nothing; 0 is no wait.
 */
export function useGuard(millis: number): boolean {
  const [ready, setReady] = useState(millis <= 0);
  useEffect(() => (millis > 0 ? afterQuiet(millis, () => setReady(true)) : undefined), [millis]);
  return ready;
}
