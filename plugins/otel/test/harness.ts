import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { PluginObserverInput } from "sypi/sdk/hooks";
import type { PluginHostInstance, PluginHostScope } from "sypi/sdk/host";
import { Host, type Request } from "../src/host.ts";
import { Otel } from "../src/otel.ts";
import { View } from "../src/view.ts";
import type { Node } from "../src/panel.ts";

export const scopeOf = (
  runId = "run-1",
  sessionId = "session-1",
  configRevision = "config-0",
): PluginHostScope =>
  ({
    runtimeId: "runtime",
    historyId: "history",
    sessionId,
    profileId: "profile",
    runId,
    operationId: "operation",
    generation: "generation",
    configRevision,
  }) as PluginHostScope;

export interface OtlpAttribute {
  readonly key: string;
  readonly value: Record<string, string | number | boolean>;
}
export interface OtlpSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly name: string;
  readonly kind: number;
  readonly startTimeUnixNano: string;
  readonly endTimeUnixNano: string;
  readonly attributes: OtlpAttribute[];
  readonly links?: { traceId: string; spanId: string }[];
  readonly status?: { code: number };
}
export interface OtlpMetric {
  readonly name: string;
  readonly unit: string;
  readonly sum: {
    readonly aggregationTemporality: number;
    readonly isMonotonic: boolean;
    readonly dataPoints: { attributes: OtlpAttribute[]; asInt?: string; asDouble?: number }[];
  };
}
/** What an OTLP/JSON request carries. */
export interface OtlpBody {
  readonly resourceSpans?: {
    resource: { attributes: OtlpAttribute[] };
    scopeSpans: { spans: OtlpSpan[] }[];
  }[];
  readonly resourceMetrics?: {
    resource: { attributes: OtlpAttribute[] };
    scopeMetrics: { metrics: OtlpMetric[] }[];
  }[];
}
export interface Received {
  readonly path: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly text: string;
  /** What the collector answered. */
  readonly status: number;
  readonly json: OtlpBody;
}

/** An attribute list as a plain object (the value's one field). */
export const attrsOf = (list: readonly OtlpAttribute[]) =>
  Object.fromEntries(list.map((a) => [a.key, Object.values(a.value)[0]]));

/** A fake OTLP/HTTP collector: records every request and answers with the status a test sets. */
export async function collector() {
  const received: Received[] = [];
  let status = 200;
  const server: Server = createServer((req, res) => {
    let text = "";
    req.on("data", (part) => (text += part));
    req.on("end", () => {
      received.push({
        path: req.url ?? "",
        headers: req.headers,
        text,
        json: JSON.parse(text) as OtlpBody,
        status,
      });
      res.writeHead(status, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    received,
    answer: (next: number) => {
      status = next;
    },
    /** The spans of every traces request, in arrival order. */
    spans: (): OtlpSpan[] =>
      received
        .filter((r) => r.status < 300 && r.path.endsWith("/traces"))
        .flatMap((r) =>
          (r.json.resourceSpans ?? []).flatMap((rs) => rs.scopeSpans.flatMap((s) => s.spans)),
        ),
    metrics: (): OtlpMetric[] =>
      received
        .filter((r) => r.status < 300 && r.path.endsWith("/metrics"))
        .flatMap((r) =>
          (r.json.resourceMetrics ?? []).flatMap((rm) => rm.scopeMetrics.flatMap((s) => s.metrics)),
        ),
    stop: () => new Promise<void>((done) => server.close(() => done())),
  };
}
export type Collector = Awaited<ReturnType<typeof collector>>;

type Settings = Record<string, unknown>;
type Phase = PluginObserverInput["phase"];
type Extra = Partial<Pick<PluginObserverInput, "usage" | "tool" | "outcome" | "relatedId">> & {
  run?: string;
  [extra: string]: unknown;
};

interface Effect {
  readonly kind: string;
  readonly destinationId?: string;
  readonly url?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
  readonly delivery?: { view: Published };
}
interface Published {
  readonly root: { children: Node[] };
  readonly fallback: { text: string };
}

/** POSTs like the host's network backend does: a covering destination, no Authorization, at most 16 KiB. */
function deliver(effect: Effect, settings: Settings) {
  const destinations = (settings["destinations"] ?? []) as { destinationId: string; url: string }[];
  const granted = destinations.find((d) => d.destinationId === effect["destinationId"]);
  const headers = effect.headers ?? {};
  if (!granted || !String(effect.url).startsWith(granted.url))
    throw new Error(`the destination does not cover ${effect.url}`);
  if (Object.keys(headers).some((n) => /^(authorization|cookie|x-api-key)$/iu.test(n)))
    throw new Error("the host refuses an Authorization header from a package");
  const body = String(effect.body);
  if (Buffer.byteLength(body) + JSON.stringify(headers).length > 16384)
    throw new Error("the host takes a request of 16 KiB");
  return new Promise<Record<string, unknown>>((resolve) => {
    const url = new URL(String(effect.url));
    const req = httpRequest(
      url,
      { method: "POST", headers: { ...headers, "Content-Length": Buffer.byteLength(body) } },
      (res) => {
        res.resume();
        res.on("end", () =>
          resolve({ status: "completed", value: { statusCode: res.statusCode, body: "" } }),
        );
      },
    );
    req.on("error", () =>
      resolve({ status: "failed", effects: "unknown", reason: "connection refused" }),
    );
    req.end(body);
  });
}

/** The plugin over a fake host (settings, effects) and a real local collector. */
export function rig(fake: Collector, over: Settings = {}) {
  let clock = Date.UTC(2026, 10, 30, 12, 0, 0);
  let settings: Settings = {
    destinations: [
      {
        destinationId: "dest",
        destinationRevision: "rev",
        method: "POST",
        url: `http://127.0.0.1:${fake.port}`,
      },
    ],
    ...over,
  };
  let events = 0;
  let configs = 0;
  let revisions = 0;
  const pending = new Map<string, Effect>();
  const published: Published[] = [];
  const warnings: string[] = [];
  const request = (async (method: string, params: Record<string, string | Effect>) => {
    if (method === "host.configuration.read")
      return { configRevision: `config-${configs}`, configuration: settings };
    if (method === "host.effect.admit") {
      const id = `a${pending.size}`;
      pending.set(id, params["effect"] as Effect);
      return { actionId: id, actionRevision: "r", remainingMs: 5000 };
    }
    const effect = pending.get(params["actionId"] as string) ?? { kind: "none" };
    if (effect.kind === "presentation.publish" && effect.delivery) {
      published.push(effect.delivery.view);
      return { status: "completed", value: { revision: `rev-${++revisions}` } };
    }
    if (effect.kind !== "network.request") throw new Error(`unexpected ${effect.kind}`);
    return deliver(effect, settings);
  }) as unknown as Request;
  const instance = {
    instanceId: "instance",
    profileId: "profile",
    generation: "generation",
    runtimeId: "runtime",
    package: { id: "otel", origin: "origin" },
  } as unknown as PluginHostInstance;
  const host = new Host(instance, request);
  const otel = new Otel(
    host,
    (message) => warnings.push(message),
    () => clock,
  );
  const view = new View(host, { registrationId: "panel", revision: "rev-0" }, otel);
  return {
    otel,
    view,
    warnings,
    published,
    advance: (ms: number) => {
      clock += ms;
    },
    at: () => clock,
    /** New settings take effect with a new configuration revision, as a hot reload does. */
    configure: (next: Settings) => {
      settings = { ...settings, ...next };
      configs += 1;
    },
    event: (phase: Phase, extra: Extra = {}) => {
      const { run, ...rest } = extra;
      const scope = scopeOf(run, "session-1", `config-${configs}`);
      return otel.observe(
        {
          phase,
          context: { kind: "operation", scope },
          eventId: `event-${++events}`,
          revision: "1",
          outcome: "completed",
          relatedId: `related-${events}`,
          subject: { kind: "none" },
          ...rest,
        } as PluginObserverInput,
        `occ-${configs}`,
      );
    },
    press: (nodeId: string) =>
      view.action({
        instanceId: "instance",
        invocationId: "inv",
        occurrenceId: "occ-action",
        scope: scopeOf("run-1", "session-1", `config-${configs}`),
        nodeId,
        value: { kind: "press" },
      } as never),
    panel: () =>
      (published.at(-1)?.root.children ?? [])
        .map((node) =>
          "text" in node ? node.text : node.kind === "button" ? `[${node.label}]` : "",
        )
        .join("\n"),
  };
}
export type Rig = ReturnType<typeof rig>;

export const usage = (model = "model-a", extra: Record<string, unknown> = {}) => ({
  modelId: model,
  provider: "messages",
  inputTokens: 100,
  outputTokens: 20,
  cachedInputTokens: 40,
  cacheWriteTokens: 10,
  costUsd: 0.5,
  finishedAtMs: null,
  ...extra,
});

/** One complete run: a request and its usage, a tool, an approval, a compaction and a subagent. */
export async function fullRun(box: Rig, run = "run-1") {
  await box.event("run.started", { run });
  await box.event("model.requested", { run, relatedId: "req-1" });
  box.advance(1200);
  await box.event("model.usage", {
    run,
    relatedId: "req-1",
    usage: usage("model-a", { finishedAtMs: box.at() }),
  });
  await box.event("approval.waiting", { run, relatedId: "ap-1", outcome: "pending" });
  box.advance(3000);
  await box.event("approval.resolved", { run, relatedId: "ap-1" });
  await box.event("tool.finished", {
    run,
    relatedId: "call-1",
    tool: { name: "command", outcome: "completed", durationMs: 800, files: 0, lines: 0 },
  });
  await box.event("compaction.waiting", { run, outcome: "pending" });
  await box.event("child.finished", { run, relatedId: "child-run" });
  await box.event("run.settled", { run });
}
