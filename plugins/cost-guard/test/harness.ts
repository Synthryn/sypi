import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHostInstance, PluginHostScope } from "sypi/sdk/host";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import { DEFAULTS, type Configuration } from "../src/config.ts";
import { Guard } from "../src/guard.ts";
import { Host, type Request } from "../src/host.ts";
import { Ledger } from "../src/ledger.ts";
import { Publisher } from "../src/publish.ts";

const reg = (name: string) => ({ registrationId: name, revision: "rev-0" });

export const scopeOf = (sessionId = "session-1", runId = "run-1"): PluginHostScope =>
  ({
    runtimeId: "runtime",
    historyId: "history",
    sessionId,
    profileId: "profile",
    runId,
    operationId: "operation",
    generation: "generation",
    configRevision: "config",
  }) as PluginHostScope;

export const DAY = new Date(2026, 10, 28, 12, 0, 0).getTime();

/** A guard over the real host/publisher code with the host's end faked: effects are recorded. */
export function rig(over: Partial<Configuration> = {}, at = DAY) {
  const directory = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-cost-guard-")));
  let config: Configuration = { ...DEFAULTS, ...over };
  let clock = at;
  let revisions = 0;
  const published: { registrationId: string; delivery: Record<string, unknown> }[] = [];
  const request = ((method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return Promise.resolve({ configRevision: "config", configuration: config });
    if (method === "host.effect.admit")
      return Promise.resolve({ actionId: "a", actionRevision: "r", remainingMs: 5000 });
    const effect = (params as { effect?: unknown }).effect;
    return Promise.resolve({
      status: "completed",
      value: { revision: `rev-${++revisions}` },
      effect,
    });
  }) as unknown as Request;
  // The execute step carries no effect: remember it from the admit step.
  let lastEffect: { registrationId: string; delivery: Record<string, unknown> } | undefined;
  const wrapped = ((method: string, params: Record<string, unknown>) => {
    if (method === "host.effect.admit")
      lastEffect = (params as unknown as { effect: typeof lastEffect }).effect;
    if (method === "host.effect.execute" && lastEffect) published.push(lastEffect);
    return (request as unknown as (m: string, p: unknown) => Promise<unknown>)(method, params);
  }) as unknown as Request;
  const instance = {
    instanceId: "instance",
    profileId: "profile",
    generation: "generation",
    runtimeId: "runtime",
    package: { id: "cost-guard", origin: "origin" },
  } as unknown as PluginHostInstance;
  const host = new Host(instance, wrapped);
  const ledger = new Ledger(directory);
  const publisher = new Publisher(host, {
    panel: reg("panel"),
    status: reg("status"),
    notice: reg("notice"),
  });
  const guard = new Guard(host, ledger, publisher, () => clock);
  let effects = 0;
  return {
    guard,
    ledger,
    published,
    advance: (ms: number) => {
      clock += ms;
    },
    remove: () => rmSync(directory, { recursive: true, force: true }),
    /** A finished provider call, as the runtime reports it. */
    usage: (call: {
      input?: number;
      output?: number;
      cached?: number;
      costUsd?: number | null;
      model?: string;
      session?: string;
      id?: string;
    }) =>
      guard.observe({
        instanceId: "instance",
        occurrenceId: "occ",
        observationId: "obs",
        handler: { id: "h", inputContract: "i", outputContract: "o" },
        remainingMs: 5000,
        event: {
          phase: "model.usage",
          context: { kind: "operation", scope: scopeOf(call.session) },
          eventId: `event-${++effects}`,
          revision: "1",
          outcome: "completed",
          relatedId: call.id ?? `effect-${effects}`,
          subject: { kind: "none" },
          usage: {
            modelId: call.model ?? "model-a",
            inputTokens: call.input ?? 0,
            outputTokens: call.output ?? 0,
            cachedInputTokens: call.cached ?? null,
            costUsd: call.costUsd === undefined ? null : call.costUsd,
            finishedAtMs: clock,
          },
        },
      } as never),
    request: (session = "session-1"): PluginTransformInput => ({
      phase: "model.before_request",
      scope: scopeOf(session),
      run: { kind: "root" },
      requestId: "request",
      instructions: [],
    }),
  };
}

export const notices = (box: ReturnType<typeof rig>) =>
  box.published
    .filter((item) => item.registrationId === "notice")
    .map((item) => item.delivery as { severity: string; text: string });
export const statusText = (box: ReturnType<typeof rig>) => {
  const last = box.published.filter((item) => item.registrationId === "status").at(-1);
  const root = (
    last?.delivery as { view: { root: { text?: string; items?: { label: string }[] } } } | undefined
  )?.view.root;
  return root?.text ?? root?.items?.[0]?.label;
};
/** The tone of the newest status publication; a plain text root is neutral. */
export const statusTone = (box: ReturnType<typeof rig>) => {
  const last = box.published.filter((item) => item.registrationId === "status").at(-1);
  const root = (last?.delivery as { view: { root: { items?: { tone: string }[] } } } | undefined)
    ?.view.root;
  return root?.items?.[0]?.tone ?? "neutral";
};
export const panelText = (box: ReturnType<typeof rig>) => {
  const last = box.published.filter((item) => item.registrationId === "panel").at(-1);
  return JSON.stringify((last?.delivery as { view: { root: unknown } } | undefined)?.view.root);
};
