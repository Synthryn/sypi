import { randomUUID } from "node:crypto";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { MemoryConsumer, type Request } from "../host/consumer.ts";
import type { Outcome } from "../host/auto-recall.ts";

/** A tool's parsed JSON result; each test asserts the shape it expects. */
export type Parsed = Record<string, unknown>;

export interface FakeHost {
  readonly consumer: MemoryConsumer;
  /** Invokes a tool or command handler; resolves its parsed `result`. */
  call(handler: string, input: unknown, at?: PluginHostScope): Promise<Parsed>;
  /** Presses a button of the panel; resolves its parsed `result`. */
  press(nodeId: string, at?: PluginHostScope): Promise<Parsed>;
  hook(input: Record<string, unknown>): Promise<Outcome>;
  observe(
    phase: string,
    at?: PluginHostScope,
    extra?: Record<string, unknown>,
    remainingMs?: number,
  ): Promise<void>;
  save(id: string, text: string, source?: string): Promise<Parsed>;
  readonly effects: PluginHostEffectSpec[];
  /** The tasks the reflection model was given. */
  readonly children: string[];
  /** The prompts the background model was given. */
  readonly background: string[];
  /** The package settings the profile holds; assign to change them between calls. */
  readonly config: { value: Record<string, unknown> | null };
  readonly state: Map<string, { revision: string; value: unknown }>;
}
export interface Options {
  /** Package settings the profile holds; null means none. */
  config?: Record<string, unknown> | null;
  /** What the reflection model answers; null makes no role available. */
  reflection?: string | null;
  /** Past sessions the host lists; the transcript of each is `User: <id>`. Absent: the capability is not granted. */
  sessions?: { id: string; turns: number }[];
  /** What the memory model answers for each background call; null makes it fail. */
  background?: string | null | ((prompt: string) => string);
  /** The workspace identity the package process was started for. */
  workspace?: string;
  /** Managed state to start from, to model a process that restarts over existing memories. */
  state?: Map<string, { revision: string; value: unknown }>;
  /** While `value` is true the approval dock refuses workspace writes: by the person's "no" unless `reason` says otherwise (for example "not-authorized" for a closed session). */
  refuseWrites?: { value: boolean; reason?: string };
  /** Skill names that already exist in the workspace: writing them fails as the host does. */
  existing?: string[];
  /** Skill names whose write fails with "file-changed" although no file exists (a concurrent writer). */
  changed?: string[];
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "generation",
  package: { origin: "local:sypi-memory", id: "memory", digest: "sha256:test" },
} as unknown as PluginHostInstance;

export const scope = (sessionId = "session", runId = "run"): PluginHostScope => ({
  runtimeId: "runtime",
  historyId: "history",
  sessionId,
  operationId: `operation-${runId}`,
  runId,
  profileId: "profile",
  generation: "generation",
  configRevision: "config",
});

const reflectRole = {
  origin: "local:sypi-memory",
  packageId: "memory",
  contributionId: "reflect",
  roleId: "reflect",
  revision: "role",
  label: "Reflection",
  credentialReference: "credential",
  modelReference: "m",
  effort: null,
  instructions: "",
  tools: [],
  fileGrantIds: [],
};
const childRef = {
  identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
  submissionId: "submission",
  execution: {
    profileId: "profile",
    runId: "child",
    generation: "generation",
    configRevision: "config",
  },
};
const snapshot = (rest: Record<string, unknown>) => ({
  child: childRef,
  parent: childRef,
  role: reflectRole,
  version: "1",
  lifecycle: "terminal",
  outcome: "completed",
  retirement: "quiescent",
  result: null,
  ...rest,
});

/** An in-memory host: managed state with revisions, scripted child work, and every effect logged. */
export function fakeHost(options: Options = {}): FakeHost {
  const state = options.state ?? new Map<string, { revision: string; value: unknown }>();
  const effects: PluginHostEffectSpec[] = [];
  const children: string[] = [];
  const background: string[] = [];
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
          parentRunId: "run",
          contextRevision: "context",
          roles:
            options.reflection === undefined || options.reflection === null ? [] : [reflectRole],
          effectiveLimits: { providerRequests: 2, active: 2, queued: 8, total: 16 },
        };
      case "child.start":
        children.push(effect.task);
        return snapshot({ lifecycle: "running", outcome: null, result: null });
      case "child.await":
        return snapshot({ result: { revision: "v", text: options.reflection ?? "" } });
      case "child.delegate":
        if ("task" in effect) children.push(effect.task);
        if (options.reflection === undefined || options.reflection === null)
          throw new Error("no role");
        return { text: options.reflection };
      case "session.read": {
        if (!options.sessions) throw new Error("not-authorized");
        if (effect.sessionId === undefined)
          return {
            sessions: options.sessions.map((s, i) => ({
              id: s.id,
              title: "",
              lastActivity: String(100 - i),
              turns: s.turns,
            })),
          };
        return {
          sessionId: effect.sessionId,
          title: "",
          text: `User: ${effect.sessionId}`,
          truncated: false,
        };
      }
      case "workspace.write":
        if (options.refuseWrites?.value)
          throw new Error(
            `workspace.write: refused (${options.refuseWrites.reason ?? "denied-by-person"})`,
          );
        if (options.existing?.some((name) => effect.path.includes(`/${name}/`)))
          throw new Error("workspace.write: failed (file-exists)");
        if (options.changed?.some((name) => effect.path.includes(`/${name}/`)))
          throw new Error("workspace.write: failed (file-changed)");
        return { status: "written" };
      case "model.background":
        background.push(effect.text);
        if (options.background === undefined || options.background === null)
          throw new Error("unavailable");
        return {
          text:
            typeof options.background === "function"
              ? options.background(effect.text)
              : options.background,
        };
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
    options.workspace ?? "/work/a",
  );
  let serial = 0;
  const call = async (handler: string, input: unknown, at = scope()) => {
    const out = await consumer.invoke(handler, `occurrence-${++serial}`, at, input, () => true);
    if (!("result" in out)) throw new Error("unexpected address reply");
    return JSON.parse(out.result) as Parsed;
  };
  const hook = (input: Record<string, unknown>) =>
    consumer.hook(`occurrence-${++serial}`, input as never);
  const save = (id: string, text: string, source = "test") =>
    call("memory.write", { id, text, source });
  const observe = (
    phase: string,
    at = scope(),
    extra: Record<string, unknown> = {},
    remainingMs = 30_000,
  ) =>
    consumer.observe({
      instanceId: "instance",
      observationId: `observation-${++serial}`,
      occurrenceId: `occurrence-${++serial}`,
      handler: {
        id: "memory-observer",
        inputContract: "observer-v1",
        outputContract: "observed-v1",
      },
      remainingMs,
      origin: { profileId: "profile", configRevision: "config", submissionId: null },
      event: { phase, context: { kind: "operation", scope: at }, ...extra },
    } as never);
  return {
    consumer,
    call,
    press: async (nodeId, at = scope()) => {
      const out = await consumer.action(
        {
          occurrenceId: `occurrence-${++serial}`,
          scope: at,
          nodeId,
          value: { kind: "press" },
        } as never,
        () => true,
      );
      return JSON.parse(out.result) as Parsed;
    },
    hook,
    observe,
    save,
    effects,
    children,
    background,
    config,
    state,
  };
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
