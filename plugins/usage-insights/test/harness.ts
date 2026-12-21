import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginObserverInput } from "@synthryn/sypi/sdk/hooks";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { DEFAULTS, type Configuration } from "../src/config.ts";
import { Host, type Request } from "../src/host.ts";
import { Recorder } from "../src/observe.ts";
import type { Drawn, Node } from "../src/panel.ts";
import { Store } from "../src/store.ts";
import { Quota } from "../src/quota.ts";
import { View } from "../src/view.ts";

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

/** Saturday 2026-11-28, noon local time. */
export const DAY = new Date(2026, 10, 28, 12, 0, 0).getTime();
export const HOUR = 3_600_000;
export const DAY_MS = 86_400_000;

type Phase = PluginObserverInput["phase"];
type Extra = Partial<Pick<PluginObserverInput, "usage" | "tool" | "outcome" | "relatedId">>;

/** The plugin over the real store, recorder and view with the host's end faked: effects are recorded. */
export function rig(
  over: Partial<Configuration> = {},
  drawn: Drawn = { badges: true, image: true },
) {
  const directory = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-insights-")));
  const workspace = join(directory, "workspace");
  const data = join(directory, "data");
  let config: Configuration = { ...DEFAULTS, ...over };
  let clock = DAY;
  let revisions = 0;
  let events = 0;
  const effects: { kind: string; [key: string]: unknown }[] = [];
  let refuse: string | undefined;
  const request = ((method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return Promise.resolve({ configRevision: "config", configuration: config });
    if (method === "host.effect.admit") {
      effects.push(params["effect"] as (typeof effects)[number]);
      return Promise.resolve({ actionId: "a", actionRevision: "r", remainingMs: 5000 });
    }
    const last = effects.at(-1);
    if (last?.kind === "workspace.write" && refuse)
      return Promise.resolve({ status: "declined", reason: refuse });
    return Promise.resolve({ status: "completed", value: { revision: `rev-${++revisions}` } });
  }) as unknown as Request;
  const instance = {
    instanceId: "instance",
    profileId: "profile",
    generation: "generation",
    runtimeId: "runtime",
    package: { id: "usage-insights", origin: "origin" },
  } as unknown as PluginHostInstance;
  const host = new Host(instance, request);
  const store = new Store(data);
  const recorder = new Recorder(store, "sypi", () => clock);
  const view = new View(
    host,
    { registrationId: "panel", revision: "rev-0" },
    store,
    workspace,
    data,
    drawn,
    () => clock,
  );
  const quota = new Quota(
    host,
    { registrationId: "quota", revision: "q0" },
    store,
    true,
    () => clock,
  );
  return {
    store,
    quota,
    view,
    recorder,
    effects,
    workspace,
    data,
    setConfig: (next: Partial<Configuration>) => {
      config = { ...config, ...next };
    },
    config: () => config,
    refuseWrites: (reason: string) => {
      refuse = reason;
    },
    advance: (ms: number) => {
      clock += ms;
    },
    at: () => clock,
    remove: () => rmSync(directory, { recursive: true, force: true }),
    /** One observer event as the runtime sends it. */
    event: (phase: Phase, extra: Extra & { session?: string; run?: string } = {}) => {
      const { session, run, ...rest } = extra;
      return recorder.record(
        {
          phase,
          context: { kind: "operation", scope: scopeOf(session, run) },
          eventId: `event-${++events}`,
          revision: "1",
          outcome: "completed",
          relatedId: `related-${events}`,
          subject: { kind: "none" },
          ...rest,
        },
        config,
      );
    },
    usage: (call: {
      model?: string;
      input?: number;
      output?: number;
      cached?: number;
      costUsd?: number | null;
      id?: string;
      session?: string;
    }) =>
      recorder.record(
        {
          phase: "model.usage",
          context: { kind: "operation", scope: scopeOf(call.session) },
          eventId: `event-${++events}`,
          revision: "1",
          outcome: "completed",
          relatedId: call.id ?? `effect-${events}`,
          subject: { kind: "none" },
          usage: {
            modelId: call.model ?? "model-a",
            provider: "messages",
            inputTokens: call.input ?? 0,
            outputTokens: call.output ?? 0,
            cachedInputTokens: call.cached ?? null,
            cacheWriteTokens: null,
            costUsd: call.costUsd === undefined ? null : call.costUsd,
            finishedAtMs: clock,
          },
        },
        config,
      ),
  };
}

/** The tree the newest panel publication carried. */
export function panelOf(box: ReturnType<typeof rig>): Node[] {
  const last = box.effects.filter((effect) => effect.kind === "presentation.publish").at(-1);
  const delivery = last?.["delivery"] as { view: { root: { children: Node[] } } } | undefined;
  return delivery?.view.root.children ?? [];
}
export function textOf(nodes: readonly Node[]): string {
  return nodes
    .flatMap((node): string[] =>
      node.kind === "group"
        ? [node.label, textOf(node.children)]
        : node.kind === "text"
          ? [node.text]
          : node.kind === "badges"
            ? node.items.map((item) => item.label)
            : node.kind === "choice"
              ? [
                  `${node.label}: ${node.options.find((o) => o.id === node.selectedId)?.label ?? ""}`,
                ]
              : node.kind === "button"
                ? [node.label]
                : [],
    )
    .join("\n");
}
