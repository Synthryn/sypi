import { expect, it } from "vitest";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import {
  attachFixture,
  createFixtureRuntime,
  FIXTURE_SCRIPTS,
  manualClock,
} from "../../../../apps/sypi/src/testing/fixture/index.ts";
import { prose } from "../../../../apps/sypi/src/testing/fixture/scripts.ts";
import { createRuntimeAdapter } from "../../../../apps/sypi/src/runtime/adapter.ts";

it("applies a burst of views in one store update at the frame, not one per view", async () => {
  const clock = manualClock();
  const runtime = createFixtureRuntime({ script: FIXTURE_SCRIPTS.stream, clock });
  const attached = attachFixture(runtime);
  let frame: (() => void) | undefined;
  const client = createClientStore({
    schedule: (flush) => {
      frame = flush;
      return () => (frame = undefined);
    },
  });
  const adapter = createRuntimeAdapter(client);
  attached.snapshot.subscribe(() => adapter.ingest(attached.snapshot.get()));
  adapter.ingest(attached.snapshot.get()); // opens the session
  frame?.();
  let updates = 0;
  client.subscribe(() => updates++);
  const done = runtime.run();
  await clock.advance(200); // twenty words arrive, ten milliseconds apart
  expect(updates).toBe(0);
  frame?.();
  expect(updates).toBe(1);
  expect(client.get().entities.blocks["assistant-1:text"]?.text).toBe(`${prose(20)} `);
  runtime.cancel();
  await done.catch(() => undefined);
});
