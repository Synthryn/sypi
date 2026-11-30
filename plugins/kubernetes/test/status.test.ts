import { afterEach, describe, expect, it } from "vitest";
import { app, calls, cleanup, cluster } from "./helpers.ts";

afterEach(cleanup);
const start = (config: Record<string, unknown> = {}, fixtures: Record<string, unknown> = {}) => {
  const { dir, kubectl } = cluster(fixtures);
  return { dir, ...app(dir, kubectl, config) };
};

describe("status segment", () => {
  it("shows the current context when a message is committed", async () => {
    const h = start();
    await h.message();
    expect(h.statuses).toEqual([{ text: "k8s dev", tone: "neutral" }]);
  });

  it("draws a protected context in the danger tone, a pinned one too", async () => {
    const current = start({}, { current: "prod-eu\n" });
    await current.message();
    expect(current.statuses).toEqual([{ text: "k8s prod-eu", tone: "danger" }]);
    const pinned = start({ context: "gke_acme_production" });
    await pinned.message();
    expect(pinned.statuses).toEqual([{ text: "k8s gke_acme_production", tone: "danger" }]);
  });

  it("publishes only when the context changed", async () => {
    const h = start();
    await h.message();
    await h.message();
    expect(h.statuses).toHaveLength(1);
  });

  it("a model request after a run's first refreshes the status, so a switched context shows", async () => {
    const h = start();
    await h.message();
    await h.request("run-1");
    expect(h.statuses).toHaveLength(1);
    h.nextConfig({ context: "gke_acme_production" });
    await h.request("run-1");
    expect(h.statuses.at(-1)).toEqual({ text: "k8s gke_acme_production", tone: "danger" });
    await h.request("run-2");
    expect(h.statuses).toHaveLength(2);
  });

  it("statusFormat, statusTone and statusSegment are settings", async () => {
    const h = start({ statusFormat: "k8s:{context}/{namespace}" }, { current: "prod-eu\n" });
    await h.message();
    expect(h.statuses.at(-1)).toEqual({ text: "k8s:prod-eu/default", tone: "danger" });
    h.nextConfig({
      statusFormat: "{context}/{namespace}",
      namespace: "payments",
      statusTone: false,
    });
    await h.message();
    expect(h.statuses.at(-1)).toEqual({ text: "prod-eu/payments", tone: "neutral" });
    h.nextConfig({ statusSegment: false });
    await h.message();
    expect(h.statuses.at(-1)).toEqual({ text: "", tone: "neutral" });
  });

  it("uses the context's own namespace", async () => {
    const h = start({ statusFormat: "{context} ({namespace})" });
    await h.message();
    expect(h.statuses.at(-1)?.text).toBe("dev (apps)");
  });

  it("hides when there is no kubectl or no context", async () => {
    const none = start({}, { current: "" });
    await none.message();
    expect(none.statuses).toEqual([]);
    const { dir } = cluster();
    const missing = app(dir, "/no/such/kubectl");
    await missing.message();
    expect(missing.statuses).toEqual([]);
    const asked = calls(none.dir);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((args) => args[0] === "config")).toBe(true);
  });
});
