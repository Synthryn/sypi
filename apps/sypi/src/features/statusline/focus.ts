import { createStore } from "../../state/create-store.ts";

/** Epoch milliseconds the running focus session ends, or `undefined` with none. One per client; it needs no process. */
export const focusEnd = createStore<number | undefined>(undefined);

/** How long `focus done` stays after a session ends. */
export const DONE_MS = 10 * 60_000;

/** `/focus-timer`: starts (`start [minutes]`, or bare), stops (`stop`), or reports; returns the message. */
export function focusCommand(
  argument: string | undefined,
  defaultMinutes: number,
  now: number,
):
  | { readonly ok: true; readonly message: string }
  | { readonly ok: false; readonly reason: string } {
  const [word = "", amount, extra] = (argument ?? "").trim().toLowerCase().split(/\s+/u);
  const minutes = amount === undefined ? undefined : Number(amount);
  const end = focusEnd.get();
  if (word === "stop" && amount === undefined) {
    focusEnd.set(undefined);
    return {
      ok: true,
      message: end === undefined ? "No focus session was running." : "Focus stopped.",
    };
  }
  const valid =
    minutes === undefined || (Number.isInteger(minutes) && minutes >= 1 && minutes <= 180);
  if ((word !== "" && word !== "start") || extra !== undefined || !valid)
    return {
      ok: false,
      reason: "Use /focus-timer start [minutes (1-180)] or /focus-timer stop",
    };
  if (word === "" && end !== undefined && end > now)
    return {
      ok: true,
      message: `Focus: ${Math.ceil((end - now) / 60_000)} min left.`,
    };
  const length = minutes ?? defaultMinutes;
  focusEnd.set(now + length * 60_000);
  return { ok: true, message: `Focus started for ${length} min.` };
}
