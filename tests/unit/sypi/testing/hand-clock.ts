import { setImmediate as turn } from "node:timers/promises";
import { eventually } from "../../../helpers/eventually.ts";

/** A clock that only moves when the test says so, while sockets and files stay real. */
export interface HandClock {
  now(): number;
  after(ms: number, run: () => void): () => void;
  /** Time does not pass while `work` is under way. */
  during<T>(work: Promise<T>): Promise<T>;
  /** What runs under `during` has ended, and whoever waits for it has gone on. */
  settled(): Promise<void>;
  /** Lets `ms` pass, each timer at its moment; `wait` false lets it pass during work too. */
  pass(ms: number, wait?: boolean): Promise<void>;
  /** The machine sleeps: the wall clock goes on, timers do not. */
  sleep(ms: number): void;
  /** How many timers are set. */
  timers(): number;
}

export function handClock(): HandClock {
  let now = Date.UTC(2026, 0, 1);
  let count = 0;
  let busy = 0;
  const timers = new Map<number, { at: number; readonly run: () => void }>();
  const settled = async (): Promise<void> => {
    await turn(); // what a timer just started has come as far as `during`
    await eventually(() => {
      if (busy > 0) throw new Error("something is still under way");
    });
    await turn();
  };
  return {
    now: () => now,
    after(ms, run) {
      const id = ++count;
      timers.set(id, { at: now + ms, run });
      return () => void timers.delete(id);
    },
    during(work) {
      busy++;
      return work.finally(() => busy--);
    },
    settled,
    async pass(ms, wait = true) {
      const end = now + ms;
      for (;;) {
        await (wait ? settled() : turn());
        const [id, next] = [...timers].toSorted(([, a], [, b]) => a.at - b.at)[0] ?? [];
        if (id === undefined || next === undefined || next.at > end) break;
        timers.delete(id);
        now = Math.max(now, next.at);
        next.run();
      }
      now = end;
    },
    sleep(ms) {
      now += ms;
      for (const timer of timers.values()) timer.at += ms;
    },
    timers: () => timers.size,
  };
}
