import { expect } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import type { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";

type Idle = {
  lastBusy: number;
  clock: { now: () => number };
  tick: () => void;
  busy: () => boolean;
  parking?: object;
  asleep: () => boolean;
};
export const idle = (host: ProcessPluginHost) => host as unknown as Idle;

/** Whether the host is parked or on its way there; `isParked` turns true only once the worker exits. */
export const asleep = (host: ProcessPluginHost) => idle(host).asleep();

/** Runs a host's idle check as if a one-minute window had passed, without waiting for its timer. */
export function endIdleWindow(host: ProcessPluginHost) {
  idle(host).lastBusy -= 60_000;
  idle(host).tick();
}

/** Parks every host and resolves once their workers have stopped; needs `idleStopMinutes` of 1. */
export async function park(hosts: readonly ProcessPluginHost[]) {
  await eventually(() => {
    for (const host of hosts) if (!asleep(host)) endIdleWindow(host);
    expect(hosts.every((host) => host.isParked)).toBe(true);
  });
}
