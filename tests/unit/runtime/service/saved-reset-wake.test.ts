import { expect, it, vi } from "vitest";
import type * as RouterModule from "../../../../packages/runtime/src/service/application/dispatch/router.ts";
import { wakeSession } from "../../../../packages/runtime/src/service/application/agent-wake.ts";
import { REFUSED, RESET, seam } from "../../../helpers/reset-probe.ts";
import { resetHarness } from "../../../helpers/reset-reentry.ts";

vi.mock("../../../../packages/runtime/src/service/application/dispatch/router.ts", async (load) =>
  (await import("../../../helpers/reset-probe.ts")).probedRouter(await load<typeof RouterModule>()),
);

const start = resetHarness();

// The wake is the runtime's own call (child, job and agent-message deliveries all end in it), so
// the real function runs against the started application's context and the session its window shows.
it("waking an idle session cannot spend a saved reset, though a person's submit on a window can", async () => {
  const run = await start();
  expect((await run.submit("person")).kind).toBe("response");

  const shown = [...run.ctx.shownSessions()][0];
  expect(shown).toBeDefined();
  expect(
    await wakeSession(run.ctx, shown?.identity.sessionId as string, shown?.profile.id as string),
  ).toBe("woken");

  const submits = seam.probes.filter((probe) => probe.method === "client.session.submit");
  expect(submits.map((probe) => probe.reentry)).toEqual([undefined, true]);
  expect(submits[0]?.reply).toMatchObject(RESET);
  expect(submits[1]?.connectionId).toMatch(/^agent-wake:/);
  // A wake window is made a controlling user for the probe, so only the marker can refuse it.
  expect(submits[1]?.armed).toBe(true);
  expect(submits[1]?.reply).toMatchObject(REFUSED);
});
