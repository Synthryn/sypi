import {
  attachFixture,
  createFixtureRuntime,
  FIXTURE_SCRIPTS,
  type FixtureScriptName,
} from "../testing/fixture/index.ts";
import type { ClientStore } from "../state/client-store.ts";
import { fixtureGoal } from "../testing/fixture/goal.ts";
import { createRuntimeAdapter } from "./adapter.ts";
import type { RuntimeSession } from "./connect.ts";
import { createSubscriptionSource } from "./subscription.ts";
import { createSubagentSource } from "./subagents.ts";
import { createQueueSource } from "./queue.ts";
import { noWorkQuit } from "./quit.ts";
import { inMemoryMemory } from "./memory.ts";
import { inMemoryMcp } from "./mcp.ts";
import { inMemoryExtensions } from "./extensions.ts";
import { inMemorySkills } from "./skill-settings.ts";
import { fixtureModels } from "./models-memory.ts";
import { fixtureProfileAdmin } from "./profile-admin.ts";
import { noPluginViews, type PluginViews, type ViewDelivery } from "./plugin-views.ts";

/** A fixture's packages publish these views and nothing else. */
const staticViews = (deliveries: readonly ViewDelivery[]): PluginViews => ({
  ...noPluginViews,
  deliveries: () => deliveries,
});

/** No provider and no runtime process: a script plays its turn and feeds the same adapter the real runtime does. */
export function fixtureSession(
  name: FixtureScriptName,
  workspace: string,
  client: ClientStore,
  options: {
    /** Answer approvals after this many ms (default 1500); `false` leaves them for the person. */
    readonly autoApproveMs?: number | false;
    readonly onError?: (error: unknown) => void;
  } = {},
): RuntimeSession {
  const { goal, catalog, views } = FIXTURE_SCRIPTS[name];
  const runtime = createFixtureRuntime({
    script: FIXTURE_SCRIPTS[name],
    ...(options.autoApproveMs === false
      ? {}
      : { autoApprove: { afterMs: options.autoApproveMs ?? 1500, decision: "approved" as const } }),
  });
  const attached = attachFixture(runtime, `Fixture ${name}`);
  const adapter = createRuntimeAdapter(client);
  const feed = (): void => {
    const { profile, projection, transcript, activity, approvalDetails } = attached.snapshot.get();
    adapter.ingest({ profile, projection, transcript, activity, approvalDetails });
  };
  const unsubscribe = attached.snapshot.subscribe(feed);
  feed();
  runtime.run().catch((error: unknown) => options.onError?.(error));
  return {
    status: { profile: `Fixture ${name}`, workspace },
    subscription: createSubscriptionSource(),
    subagents: createSubagentSource(),
    queue: createQueueSource(),
    exit: noWorkQuit(),
    memory: inMemoryMemory(),
    mcp: inMemoryMcp(),
    extensions:
      catalog === undefined
        ? inMemoryExtensions({})
        : inMemoryExtensions(catalog.packages, catalog.offers, catalog.bundles, catalog.installed),
    ...(views === undefined ? {} : { pluginViews: staticViews(views) }),
    skills: () => inMemorySkills(),
    models: fixtureModels(),
    admin: fixtureProfileAdmin(`Fixture ${name}`),
    setPolicy: () => Promise.resolve({ ok: true }),
    sessionId: attached.snapshot.get().projection.identity.sessionId,
    detach: () => Promise.resolve({ ok: false, reason: "the fixture has no runtime to leave" }),
    control: {
      ...(goal === undefined ? {} : { goal: fixtureGoal(goal) }),
      send: () =>
        Promise.resolve({
          ok: false,
          reason: "the fixture plays one scripted turn and takes no prompts",
        }),
      shell: () =>
        Promise.resolve({ ok: false, reason: "the fixture has no workspace to run commands in" }),
      stop: () => {
        runtime.cancel();
        return Promise.resolve({ ok: true });
      },
      approve: (approvalId, choice) =>
        Promise.resolve(
          runtime.resolveApproval(choice === "deny" ? "denied" : "approved", approvalId)
            ? { ok: true }
            : { ok: false, reason: "that approval is no longer waiting" },
        ),
      cancelJob: (jobId) =>
        Promise.resolve(
          runtime.cancelJob(jobId)
            ? { ok: true }
            : { ok: false, reason: "that job is not running" },
        ),
      jobOutput: (jobId, offset, limit) => {
        const range = runtime.jobOutput(jobId, offset, limit);
        return Promise.resolve(
          range === undefined ? { ok: false, reason: "that job is gone" } : { ok: true, range },
        );
      },
      answerAsk: (askId, answer) =>
        Promise.resolve(
          runtime.resolveAsk(askId, answer)
            ? { ok: true }
            : { ok: false, reason: "that question is no longer waiting" },
        ),
    },
    close: () => {
      runtime.cancel();
      unsubscribe();
      attached.stop();
      return Promise.resolve();
    },
  };
}
