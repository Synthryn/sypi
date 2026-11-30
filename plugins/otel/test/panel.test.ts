import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { declarations } from "../src/declarations.ts";
import { interactionsOf } from "../src/panel.ts";
import { collector, fullRun, rig, type Collector } from "./harness.ts";

let fake: Collector;
beforeEach(async () => {
  fake = await collector();
});
afterEach(() => fake.stop());

describe("the panel", () => {
  it("shows the collector, the last export, the queue and the failures, with Test connection and Refresh", async () => {
    const box = rig(fake);
    await fullRun(box);
    await box.press("refresh");
    const text = box.panel();
    expect(text).toContain(
      `Collector: http://127.0.0.1:${fake.port} (traces /v1/traces, metrics /v1/metrics)`,
    );
    expect(text).toMatch(/Last export: 2026-11-30 12:00:04 UTC, ok \(HTTP 200, metrics\)/u);
    expect(text).toContain("Queued: 0 spans of 512");
    expect(text).toContain("Exported: 6 spans from 1 run; 0 runs not sampled");
    expect(text).toContain("Failures: 0; dropped: 0 spans");
    expect(text).toContain("no message text, arguments or output is ever sent");
    expect(text).toContain("[Test connection]");
    expect(text).toContain("[Refresh]");
  });

  it("publishes a tree that uses exactly the interactions the view declares", async () => {
    const box = rig(fake);
    await box.press("refresh");
    const view = box.published.at(-1);
    const declared = declarations.find((d) => d.kind === "view");
    expect(declared && "requiredInteractions" in declared).toBe(true);
    const required =
      declared && "requiredInteractions" in declared ? [...declared.requiredInteractions] : [];
    expect(interactionsOf(view?.root.children ?? []).toSorted()).toEqual(required.toSorted());
  });

  it("tells how to connect while no collector is", async () => {
    const box = rig(fake, { destinations: [] });
    await box.press("refresh");
    expect(box.panel()).toContain("Connect an HTTP API");
  });

  it("shows failures and drops after the collector went down", async () => {
    const box = rig(fake, { queueSpans: 16 });
    fake.answer(500);
    await fullRun(box, "a");
    await fullRun(box, "b");
    await fullRun(box, "c");
    await box.press("refresh");
    const text = box.panel();
    expect(text).toMatch(/Last export: .*failed \(the collector answered HTTP 500\)/u);
    expect(text).toMatch(/Queued: 16 spans of 16; waiting before the next try/u);
    expect(text).toMatch(/Failures: 1; dropped: 2 spans/u);
  });
});

describe("Test connection", () => {
  it("sends one span with no content and reports acceptance", async () => {
    const box = rig(fake);
    await box.press("test");
    expect(fake.spans().map((s) => s.name)).toEqual(["sypi.connection.test"]);
    expect(box.panel()).toContain("The collector accepted a test span.");
    expect(box.panel()).toContain("connection test");
  });

  it("reports the collector's refusal and lifts the backoff on a later success", async () => {
    const box = rig(fake);
    fake.answer(401);
    await box.press("test");
    expect(box.panel()).toContain("Test failed: the collector answered HTTP 401.");
    expect(box.otel.pipeline("profile").exporter.waiting).toBe(true);
    fake.answer(200);
    await box.press("test");
    expect(box.panel()).toContain("accepted");
    expect(box.otel.pipeline("profile").exporter.waiting).toBe(false);
  });

  it("explains setup when nothing is connected", async () => {
    const box = rig(fake, { destinations: [] });
    await box.press("test");
    expect(fake.received).toHaveLength(0);
    expect(box.panel()).toContain("not connected");
  });

  it("refuses an action it does not know", async () => {
    const box = rig(fake);
    await box.press("nope");
    expect(box.panel()).toContain("no longer available");
  });
});
