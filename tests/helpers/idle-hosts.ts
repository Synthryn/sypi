import { expect, vi } from "vitest";
import { managedFixture } from "./plugin-management-fixture.ts";
import { ProcessPluginHost } from "../../packages/runtime/src/plugins/process-host.ts";
import type { PluginHostStateModel } from "../../packages/runtime/src/plugins/host-state.ts";
import type { HostCore } from "../../packages/runtime/src/plugins/process-host-state.ts";

// idleStopMinutes is in minutes; a quiet host is checked once a second.
export const SHORT = 0.0005;
export type Internals = {
  launch: (...args: unknown[]) => unknown;
  park: () => void;
  retainOccurrence: (...args: unknown[]) => void;
  parking: unknown;
  resume: () => Promise<void>;
  input: {
    readonly argv: readonly string[];
    readonly ledger: { snapshot(): { instances: number; allocations: number; bytes: number } };
  };
  live: Launched;
};
export type Launched = { core: HostCore; model: PluginHostStateModel };
export const internals = (host: ProcessPluginHost) => host as unknown as Internals;

export type Context = {
  hosts: ProcessPluginHost[];
  runtime: Parameters<Parameters<typeof managedFixture>[0]>[0]["runtime"];
  allParked: () => Promise<void>;
  /** Counts worker launches (wakes) across every host. */
  launches: () => { count: () => number };
};

export async function withIdleHosts(
  options: { minutes?: () => number; holds?: () => boolean },
  check: (context: Context) => Promise<void>,
) {
  const hosts: ProcessPluginHost[] = [];
  const real = ProcessPluginHost.start.bind(ProcessPluginHost);
  const started = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
    const host = await real(input);
    hosts.push(host);
    return host;
  });
  try {
    await managedFixture(
      async ({ management, runtime, artifactPath, sha256 }) => {
        await management.approve(
          "user",
          (await management.review("user", artifactPath, sha256)).reviewId,
        );
        await check({
          hosts,
          runtime,
          allParked: () =>
            vi.waitFor(() => expect(hosts.every((host) => host.isParked)).toBe(true), {
              timeout: 8000,
            }),
          launches: () => {
            const spies = hosts.map((host) => vi.spyOn(internals(host), "launch"));
            return { count: () => spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0) };
          },
        });
      },
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      undefined,
      {
        idleStopMinutes: options.minutes ?? (() => SHORT),
        ...(options.holds ? { holdsHost: options.holds } : {}),
      },
    );
  } finally {
    started.mockRestore();
  }
}
