import { randomUUID } from "node:crypto";
import type { PluginHostEffectSpec, PluginHostInstance, PluginHostScope } from "sypi/sdk/host";
import { MemoryConsumer, type Request } from "../host/consumer.ts";
import type { Outcome } from "../host/auto-recall.ts";

/** A tool's parsed JSON result; each test asserts the shape it expects. */
// oxlint-disable-next-line typescript/no-explicit-any
export type Parsed = Record<string, any>;

export interface FakeHost {
  readonly consumer: MemoryConsumer;
  /** Invokes a tool or command handler; resolves its parsed `result`. */
  call(handler: string, input: unknown, at?: PluginHostScope): Promise<Parsed>;
  hook(input: Record<string, unknown>): Promise<Outcome>;
  observe(phase: string, at?: PluginHostScope): Promise<void>;
  save(id: string, text: string, source?: string): Promise<Parsed>;
  readonly effects: PluginHostEffectSpec[];
  /** The tasks the reflection model was given. */
  readonly children: string[];
  /** The package settings the profile holds; assign to change them between calls. */
  readonly config: { value: Record<string, unknown> | null };
  readonly state: Map<string, { revision: string; value: unknown }>;
}
export interface Options {
  /** Package settings the profile holds; null means none. */
  config?: Record<string, unknown> | null;
  /** What the reflection model answers; null makes no role available. */
  reflection?: string | null;
  /** Managed state to start from, to model a process that restarts over existing memories. */
  state?: Map<string, { revision: string; value: unknown }>;
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "generation",
  package: { origin: "local:sypi-memory", id: "memory", digest: "sha256:test" },
} as unknown as PluginHostInstance;

export const scope = (sessionId = "session", runId = "run"): PluginHostScope =>
  ({
    runtimeId: "runtime",
    historyId: "history",
    sessionId,
    operationId: `operation-${runId}`,
    runId,
    profileId: "profile",
    generation: "generation",
    configRevision: "config",
  }) as unknown as PluginHostScope;

/** An in-memory host: managed state with revisions, scripted child work, and every effect logged. */
export function fakeHost(options: Options = {}): FakeHost {
  const state = options.state ?? new Map<string, { revision: string; value: unknown }>();
  const effects: PluginHostEffectSpec[] = [];
  const children: string[] = [];
  const config = { value: options.config ?? null };
  let admitted: PluginHostEffectSpec | undefined;
  const execute = (effect: PluginHostEffectSpec): unknown => {
    effects.push(effect);
    switch (effect.kind) {
      case "state.read": {
        const entry = state.get(effect.key);
        return { revision: entry?.revision ?? null, value: entry?.value ?? null };
      }
      case "state.compare-exchange": {
        if ((state.get(effect.key)?.revision ?? null) !== effect.expectedRevision)
          throw new Error("conflict");
        const revision = randomUUID();
        state.set(effect.key, { revision, value: effect.value });
        return { revision };
      }
      case "presentation.publish":
        return { revision: randomUUID() };
      case "child.roles":
        return {
          contextRevision: "context",
          roles:
            options.reflection === undefined || options.reflection === null
              ? []
              : [{ roleId: "reflect", revision: "role", label: "Reflection", modelReference: "m" }],
        };
      case "child.start":
        children.push(effect.task);
        return { child: { execution: { runId: "child" } } };
      case "child.await":
        return { result: { text: options.reflection ?? "" } };
      case "child.delegate":
        if ("task" in effect) children.push(effect.task);
        if (options.reflection === undefined || options.reflection === null)
          throw new Error("no role");
        return { text: options.reflection };
      default:
        throw new Error(`unexpected effect ${effect.kind}`);
    }
  };
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.effect.admit") {
      admitted = params["effect"] as PluginHostEffectSpec;
      return { actionId: "action", actionRevision: "revision", remainingMs: 5000 };
    }
    if (method === "host.effect.execute") {
      try {
        return { status: "completed", value: execute(admitted as PluginHostEffectSpec) };
      } catch (error) {
        return { status: "failed", reason: String(error) };
      }
    }
    if (method === "host.configuration.read")
      return { configRevision: "config", configuration: config.value };
    throw new Error(`unexpected request ${method}`);
  }) as unknown as Request;
  const consumer = new MemoryConsumer(
    instance,
    request,
    { registrationId: "registration", revision: "view-0" },
    () => true,
  );
  let serial = 0;
  const call = async (handler: string, input: unknown, at = scope()) => {
    const out = await consumer.invoke(handler, `occurrence-${++serial}`, at, input, () => true);
    return JSON.parse(out.result) as Parsed;
  };
  const hook = (input: Record<string, unknown>) =>
    consumer.hook(`occurrence-${++serial}`, input as never);
  const save = (id: string, text: string, source = "test") =>
    call("memory.write", { id, text, source });
  const observe = (phase: string, at = scope()) =>
    consumer.observe({
      instanceId: "instance",
      observationId: `observation-${++serial}`,
      occurrenceId: `occurrence-${++serial}`,
      handler: {
        id: "memory-observer",
        inputContract: "observer-v1",
        outputContract: "observed-v1",
      },
      remainingMs: 5000,
      origin: { profileId: "profile", configRevision: "config", submissionId: null },
      event: { phase, context: { kind: "operation", scope: at } },
    } as never);
  return { consumer, call, hook, observe, save, effects, children, config, state };
}

/** The memories saved so far, as stored. */
export function records(host: FakeHost) {
  const entry = host.state.get("memories");
  if (!entry) throw new Error("No memories saved");
  return (entry.value as { records: { id: string; text: string; source: { label: string } }[] })
    .records;
}

/** Three related style memories and one unrelated memory. */
export async function seed(host: FakeHost) {
  await host.save("style-tabs", "The user prefers tabs for indentation");
  await host.save("style-width", "The user wants a 100 column limit for style");
  await host.save("style-quotes", "The user likes single quotes in style guides");
  await host.save("db-port", "The database listens on port 5432");
}
