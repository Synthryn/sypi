import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RETRY_MS } from "../src/exporter.ts";
import { attrsOf, collector, fullRun, rig, usage, type Collector, type Rig } from "./harness.ts";

let fake: Collector;
beforeEach(async () => {
  fake = await collector();
});
afterEach(() => fake.stop());

const byName = (name: string) => fake.spans().filter((s) => s.name === name);

describe("a run's trace", () => {
  it("is one root span with a child per model request, tool, approval, compaction and subagent", async () => {
    const box = rig(fake, { includeToolNames: true, resourceAttributes: "team=platform, env=dev" });
    await fullRun(box);
    const spans = fake.spans();
    const root = spans.find((s) => s.name === "sypi.run");
    expect(root).toBeDefined();
    const mine = spans.filter((s) => s.traceId === root?.traceId);
    expect(mine.map((s) => s.name).toSorted()).toEqual([
      "sypi.approval",
      "sypi.compaction",
      "sypi.model.request",
      "sypi.run",
      "sypi.subagent",
      "sypi.tool command",
    ]);
    expect(root?.parentSpanId).toBeUndefined();
    const children = mine.filter((s) => s !== root);
    expect(children).toHaveLength(5);
    for (const span of children) expect(span.parentSpanId).toBe(root?.spanId);
    expect(new Set(mine.map((s) => s.spanId)).size).toBe(mine.length);
    expect(root?.traceId).toMatch(/^[0-9a-f]{32}$/u);
    expect(root?.spanId).toMatch(/^[0-9a-f]{16}$/u);
    for (const span of mine) expect(span.startTimeUnixNano).toMatch(/^\d{19}$/u);
  });

  it("carries provider, model, tokens, cache, cost and latency on a model request", async () => {
    const box = rig(fake);
    await fullRun(box);
    const [request] = byName("sypi.model.request");
    expect(request?.kind).toBe(3);
    expect(attrsOf(request?.attributes ?? [])).toMatchObject({
      "gen_ai.system": "messages",
      "gen_ai.request.model": "model-a",
      "gen_ai.usage.input_tokens": "100",
      "gen_ai.usage.output_tokens": "20",
      "sypi.usage.cache_read_tokens": "40",
      "sypi.usage.cache_write_tokens": "10",
      "sypi.cost.usd": 0.5,
      "sypi.model.latency_ms": "1200",
    });
    expect(BigInt(request?.endTimeUnixNano ?? 0) - BigInt(request?.startTimeUnixNano ?? 0)).toBe(
      1_200_000_000n,
    );
  });

  it("times a tool by its reported duration and an approval by its wait, and links a subagent's trace", async () => {
    const box = rig(fake);
    await box.event("run.started", { run: "child-run" });
    await box.event("run.settled", { run: "child-run" });
    await fullRun(box);
    const [tool] = byName("sypi.tool");
    expect(attrsOf(tool?.attributes ?? [])).toMatchObject({
      "sypi.outcome": "completed",
      "sypi.tool.duration_ms": "800",
    });
    const [approval] = byName("sypi.approval");
    expect(attrsOf(approval?.attributes ?? [])).toMatchObject({
      "sypi.approval.decision": "allowed",
      "sypi.approval.wait_ms": "3000",
    });
    const childRoot = fake
      .spans()
      .find((s) => s.name === "sypi.run" && s.spanId !== approval?.parentSpanId);
    const [sub] = byName("sypi.subagent");
    expect(sub?.links).toEqual([{ traceId: childRoot?.traceId, spanId: childRoot?.spanId }]);
  });

  it("marks a failed request and a failed tool as errors", async () => {
    const box = rig(fake);
    await box.event("run.started");
    await box.event("model.requested", { relatedId: "req" });
    await box.event("model.completed", { relatedId: "req", outcome: "failed" });
    await box.event("tool.finished", {
      tool: { name: "edit", outcome: "failed", durationMs: 5, files: 1, lines: 0 },
    });
    await box.event("tool.finished", {
      tool: { name: "edit", outcome: "denied", durationMs: 0, files: 1, lines: 0 },
    });
    await box.event("run.settled", { outcome: "failed" });
    expect(byName("sypi.model.request")[0]?.status?.code).toBe(2);
    expect(byName("sypi.tool").map((s) => s.status?.code)).toEqual([2, undefined]);
    expect(byName("sypi.run")[0]?.status?.code).toBe(2);
  });

  it("names the service and carries the resource attributes", async () => {
    const box = rig(fake, {
      serviceName: "dev-box",
      resourceAttributes: "team=platform, bad pair,env=dev",
    });
    await fullRun(box);
    const resource = fake.received[0]?.json.resourceSpans?.[0]?.resource;
    expect(attrsOf(resource?.attributes ?? [])).toMatchObject({
      "service.name": "dev-box",
      team: "platform",
      env: "dev",
    });
  });

  it("exports a run end only: nothing is sent before it", async () => {
    const box = rig(fake);
    await box.event("run.started");
    await box.event("model.usage", { usage: usage() });
    expect(fake.received).toHaveLength(0);
    await box.event("run.settled");
    expect(fake.received.length).toBeGreaterThan(0);
    for (const r of fake.received) expect(r.headers["content-type"]).toBe("application/json");
  });
});

describe("privacy", () => {
  const SECRETS = ["rm -rf /secret", "hunter2-password", "src/private/plan.ts", "tool-secret-kind"];
  const leaky = async (box: Rig) => {
    await box.event("run.started");
    await box.event("model.requested", { relatedId: "req" });
    await box.event("model.usage", { relatedId: "req", usage: usage("gateway-internal-7") });
    // The host never sends these; a plugin must still not export them if it ever did.
    const tool = {
      name: "tool-secret-kind",
      outcome: "completed",
      durationMs: 3,
      files: 1,
      lines: 2,
      arguments: { command: SECRETS[0] },
      output: SECRETS[1],
      path: SECRETS[2],
    };
    await box.event("tool.finished", { tool: tool as never });
    await box.event("message.committed", {
      message: { role: "user", text: "please use hunter2-password" },
    });
    await box.event("run.settled");
  };

  it("never exports text, arguments, output or paths, nor tool and model names unless asked", async () => {
    const box = rig(fake, { includeModelNames: false });
    await leaky(box);
    const all = fake.received.map((r) => r.text).join("\n");
    for (const secret of [...SECRETS, "gateway-internal-7", "please use", "arguments"])
      expect(all).not.toContain(secret);
    expect(all).not.toMatch(/stringValue":"(command|read|edit)"/u);
  });

  it("names the tool kind and the model only when the settings say so", async () => {
    const box = rig(fake, { includeToolNames: true });
    await leaky(box);
    const all = fake.received.map((r) => r.text).join("\n");
    expect(all).toContain("tool-secret-kind");
    expect(all).toContain("gateway-internal-7");
    for (const secret of [SECRETS[0], SECRETS[1], SECRETS[2]]) expect(all).not.toContain(secret);
  });

  it("keeps exotic characters out of a name", async () => {
    const box = rig(fake, { includeToolNames: true });
    await box.event("run.started");
    await box.event("tool.finished", {
      tool: { name: 'a b"c\nd', outcome: "completed", durationMs: 1, files: 0, lines: 0 },
    });
    await box.event("run.settled");
    expect(byName("sypi.tool a_b_c_d")).toHaveLength(1);
  });
});

describe("metrics", () => {
  it("counts tokens, cost, requests and tool calls as cumulative sums that grow with each run", async () => {
    const box = rig(fake);
    await fullRun(box, "run-1");
    await fullRun(box, "run-2");
    const sent = fake.metrics();
    const sums = (name: string, at: "first" | "last") =>
      (at === "first" ? sent.find((m) => m.name === name) : sent.findLast((m) => m.name === name))
        ?.sum;
    expect(sums("sypi.tokens", "last")).toMatchObject({
      aggregationTemporality: 2,
      isMonotonic: true,
    });
    const input = (at: "first" | "last") =>
      sums("sypi.tokens", at)?.dataPoints.find(
        (p) => attrsOf(p.attributes)["sypi.token.type"] === "input",
      );
    expect(input("first")?.asInt).toBe("100");
    expect(input("last")?.asInt).toBe("200");
    expect(sums("sypi.cost", "last")?.dataPoints[0]?.asDouble).toBe(1);
    expect(sums("sypi.model.requests", "last")?.dataPoints[0]?.asInt).toBe("2");
    const calls = sums("sypi.tool.calls", "last")?.dataPoints[0];
    expect(calls?.asInt).toBe("2");
    expect(attrsOf(calls?.attributes ?? [])).toEqual({ "sypi.outcome": "completed" });
  });

  it("is left out when exportMetrics is off", async () => {
    const box = rig(fake, { exportMetrics: false });
    await fullRun(box);
    expect(fake.metrics()).toHaveLength(0);
    expect(fake.spans().length).toBeGreaterThan(0);
  });

  it("goes to the configured paths", async () => {
    const box = rig(fake, { tracesPath: "/otlp/t", metricsPath: "/otlp/m" });
    await fullRun(box);
    expect(new Set(fake.received.map((r) => r.path))).toEqual(new Set(["/otlp/t", "/otlp/m"]));
  });
});

describe("sampling", () => {
  it("at 0% exports no trace but still counts every run", async () => {
    const box = rig(fake, { samplingPercent: 0 });
    await fullRun(box);
    expect(fake.spans()).toHaveLength(0);
    expect(fake.metrics().length).toBeGreaterThan(0);
    expect(box.otel.pipeline("profile").exporter.stats.unsampledRuns).toBe(1);
  });

  it("at 100% exports every run", async () => {
    const box = rig(fake);
    await fullRun(box, "a");
    await fullRun(box, "b");
    expect(byName("sypi.run")).toHaveLength(2);
  });
});

const run = async (box: Rig, id: string, models = 6) => {
  await box.event("run.started", { run: id });
  for (let i = 0; i < models; i++) await box.event("model.usage", { run: id, usage: usage() });
  await box.event("run.settled", { run: id });
};

describe("a collector that is down", () => {
  it("keeps a bounded queue, drops the oldest with a counted warning and does not retry at every run end", async () => {
    const box = rig(fake, { queueSpans: 16 });
    fake.answer(503);
    await run(box, "r1");
    const first = fake.received.length;
    expect(first).toBe(1);
    const { exporter } = box.otel.pipeline("profile");
    expect(exporter.stats).toMatchObject({ failures: 1, lastOk: false });
    expect(exporter.stats.lastDetail).toContain("503");
    expect(box.warnings.some((w) => w.includes("503"))).toBe(true);
    for (const id of ["r2", "r3", "r4"]) await run(box, id);
    expect(fake.received).toHaveLength(first);
    expect(exporter.queued).toBe(16);
    expect(exporter.stats.droppedSpans).toBe(4 * 7 - 16);
    expect(box.warnings.some((w) => /dropped \d+ spans/u.test(w))).toBe(true);
  });

  it("sends what is queued once the collector is back", async () => {
    const box = rig(fake, { queueSpans: 16 });
    fake.answer(503);
    await run(box, "r1");
    await run(box, "r2");
    fake.answer(200);
    box.advance(RETRY_MS + 1);
    await run(box, "r3");
    const { exporter } = box.otel.pipeline("profile");
    expect(exporter.queued).toBe(0);
    expect(exporter.stats).toMatchObject({ lastOk: true, streak: 0 });
    expect(fake.spans().length).toBe(16);
    expect(exporter.stats.exportedSpans).toBe(16);
  });

  it("treats an unreachable address like a failure", async () => {
    const box = rig(fake);
    await fake.stop();
    await run(box, "r1");
    const { exporter } = box.otel.pipeline("profile");
    expect(exporter.stats).toMatchObject({ failures: 1, lastOk: false });
    expect(exporter.stats.lastDetail).toContain("failed");
    expect(exporter.queued).toBe(7);
    fake = await collector();
  });
});

describe("batching", () => {
  it("splits a long queue into requests that stay inside the host's 16 KiB", async () => {
    const box = rig(fake, { exportMetrics: false });
    await box.event("run.started");
    for (let i = 0; i < 90; i++) await box.event("model.usage", { usage: usage(`model-${i}`) });
    await box.event("run.settled");
    expect(fake.received.length).toBeGreaterThan(2);
    for (const r of fake.received) expect(Buffer.byteLength(r.text)).toBeLessThanOrEqual(12_000);
    expect(fake.spans()).toHaveLength(91);
  });

  it("records a run past the per-run bound as dropped spans on its root", async () => {
    const box = rig(fake, { queueSpans: 4096, exportMetrics: false });
    await box.event("run.started");
    for (let i = 0; i < 450; i++)
      await box.event("tool.finished", {
        tool: { name: "read", outcome: "completed", durationMs: 1, files: 1, lines: 0 },
      });
    await box.event("run.settled");
    // One run end sends at most eight requests; the rest of the queue waits for the next.
    const { exporter } = box.otel.pipeline("profile");
    expect(byName("sypi.tool").length + exporter.queued).toBe(400);
    expect(attrsOf(byName("sypi.run")[0]?.attributes ?? [])["sypi.run.dropped_spans"]).toBe("50");
  });
});

describe("settings", () => {
  it("send nothing while no collector is connected", async () => {
    const box = rig(fake, { destinations: [] });
    await fullRun(box);
    expect(fake.received).toHaveLength(0);
  });

  it("send nothing while paused, and apply a changed setting from the next configuration", async () => {
    const box = rig(fake, { enabled: false });
    await fullRun(box);
    expect(fake.received).toHaveLength(0);
    box.configure({ enabled: true, includeToolNames: true });
    await fullRun(box, "run-2");
    expect(byName("sypi.tool command")).toHaveLength(1);
  });
});
