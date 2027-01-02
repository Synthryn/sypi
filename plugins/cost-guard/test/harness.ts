import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import { DEFAULTS, type Configuration } from "../src/config.ts";
import { Guard } from "../src/guard.ts";
import { Host, type Request } from "../src/host.ts";
import { Ledger } from "../src/ledger.ts";
import { Publisher } from "../src/publish.ts";

const reg = (name: string) => ({ registrationId: name, revision: "rev-0" });

export const scopeOf = (sessionId = "session-1", runId = "run-1"): PluginHostScope => ({
  runtimeId: "runtime",
  historyId: "history",
  sessionId,
  profileId: "profile",
  runId,
  operationId: "operation",
  generation: "generation",
  configRevision: "config",
});

export const DAY = new Date(2026, 10, 28, 12, 0, 0).getTime();

interface Published {
  registrationId: string;
  delivery: Record<string, unknown>;
}

/** A guard over the real host/publisher code with the host's end faked: effects are recorded. */
export function rig(
  over: Partial<Configuration> = {},
  at = DAY,
  prepare: (directory: string) => void = () => undefined,
) {
  const directory = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-cost-guard-")));
  prepare(directory);
  let settings: unknown = { ...DEFAULTS, ...over };
  let drawing = true;
  let clock = at;
  let revisions = 0;
  const published: Published[] = [];
  let admitted: Published | undefined;
  const request = ((method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return settings instanceof Error
        ? Promise.reject(settings)
        : Promise.resolve({ configRevision: "config", configuration: settings });
    if (method === "host.effect.admit") {
      if (!drawing) return Promise.reject(new Error("limit-exceeded"));
      admitted = params["effect"] as Published;
      return Promise.resolve({ actionId: "a", actionRevision: "r", remainingMs: 5000 });
    }
    // The execute step carries no effect, so the admitted one is recorded.
    if (method === "host.effect.execute" && admitted) published.push(admitted);
    return Promise.resolve({ status: "completed", value: { revision: `rev-${++revisions}` } });
  }) as unknown as Request;
  const instance = {
    instanceId: "instance",
    profileId: "profile",
    generation: "generation",
    runtimeId: "runtime",
    package: { id: "cost-guard", origin: "origin" },
  } as unknown as PluginHostInstance;
  const host = new Host(instance, request);
  const ledger = new Ledger(directory);
  const publisher = new Publisher(host, {
    panel: reg("panel"),
    status: reg("status"),
    notice: reg("notice"),
  });
  const guard = new Guard(
    host,
    ledger,
    publisher,
    () => Promise.resolve(),
    () => clock,
  );
  let effects = 0;
  return {
    guard,
    ledger,
    directory,
    published,
    /** What the host answers from now on when the package reads its settings; an Error is thrown. */
    setSettings: (next: unknown) => {
      settings = next;
    },
    /** From now on the host refuses every publication. */
    refuseDrawing: () => {
      drawing = false;
    },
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
    message: (): PluginTransformInput => ({
      phase: "message.before_request",
      scope: scopeOf(),
      run: { kind: "root" },
      messages: [],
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
