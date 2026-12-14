import { expect, it, vi } from "vitest";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";

it("an old generation retiring while a refresh registers leaves the new hosts running", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, workspace }) => {
    const review = await management.review("user", artifactPath, sha256);
    const installed = await management.approve("user", review.reviewId);
    // Queued work keeps the first generation from draining past the next refresh.
    const lease = runtime.dispatcher.generations.acquire(
      installed.generation,
      "queued-work",
      "retained command",
    );
    await runtime.refresh();
    let candidate: string | undefined;
    const realStart = ProcessPluginHost.start.bind(ProcessPluginHost);
    vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
      candidate = input.instance.generation;
      const host = await realStart(input);
      // The work ends while the candidate's worker registers, so the first generation retires then.
      lease.release();
      return host;
    });
    const shutdown = vi.spyOn(ProcessPluginHost.prototype, "shutdown");
    await runtime.refresh();
    expect(candidate).toBeDefined();
    const live = runtime.hostsOf(workspace);
    expect(live.map(({ instance }) => instance.generation)).toContain(candidate);
    const stopped = shutdown.mock.contexts;
    expect(live.filter(({ host }) => stopped.includes(host))).toEqual([]);
  });
});
