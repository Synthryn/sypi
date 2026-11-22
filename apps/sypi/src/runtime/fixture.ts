import {
  attachFixture,
  createFixtureRuntime,
  FIXTURE_SCRIPTS,
  type FixtureScriptName,
} from "../testing/fixture/index.ts";
import type { ClientStore } from "../state/client-store.ts";
import { createRuntimeAdapter } from "./adapter.ts";
import type { RuntimeSession } from "./connect.ts";

/** No provider and no runtime process: a script plays its turn and feeds the same adapter the real runtime does. */
export function fixtureSession(
  name: FixtureScriptName,
  workspace: string,
  client: ClientStore,
  options: { readonly autoApproveMs?: number; readonly onError?: (error: unknown) => void } = {},
): RuntimeSession {
  const runtime = createFixtureRuntime({
    script: FIXTURE_SCRIPTS[name],
    autoApprove: { afterMs: options.autoApproveMs ?? 1500, decision: "approved" },
  });
  const attached = attachFixture(runtime, `Fixture ${name}`);
  const adapter = createRuntimeAdapter(client);
  const feed = (): void => {
    const { profile, projection, transcript } = attached.snapshot.get();
    adapter.ingest({ profile, projection, transcript });
  };
  const unsubscribe = attached.snapshot.subscribe(feed);
  feed();
  runtime.run().catch((error: unknown) => options.onError?.(error));
  return {
    status: { profile: `Fixture ${name}`, workspace },
    control: {
      send: () =>
        Promise.resolve({
          ok: false,
          reason: "the fixture plays one scripted turn and takes no prompts",
        }),
      stop: () => {
        runtime.cancel();
        return Promise.resolve({ ok: true });
      },
    },
    close: () => {
      runtime.cancel();
      unsubscribe();
      attached.stop();
      return Promise.resolve();
    },
  };
}
