import { afterEach, describe, expect, it } from "vitest";
import { app, calls, cleanup, cluster, refusal } from "./helpers.ts";

afterEach(cleanup);
const start = (config: Record<string, unknown> = {}, fixtures: Record<string, unknown> = {}) => {
  const { dir, kubectl } = cluster(fixtures);
  return { dir, ...app(dir, kubectl, config) };
};

describe("k8s.contexts", () => {
  it("marks the current context and the protected ones", async () => {
    const h = start();
    const card = await h.call("k8s.contexts", {});
    expect(card.rows).toEqual([
      ["*", "dev", "dev-cluster", "apps", ""],
      ["", "prod-eu", "prod-cluster", "default", "protected"],
    ]);
    expect(card.meta).toContainEqual({ key: "current", value: "dev" });
  });

  it("names the pin and shows it as the current one", async () => {
    const card = await start({ context: "prod-eu", namespace: "payments" }).call(
      "k8s.contexts",
      {},
    );
    expect(card.rows.map((row) => row[0])).toEqual(["", "*"]);
    expect(card.meta).toContainEqual({ key: "pinned", value: "prod-eu" });
    expect(card.meta).toContainEqual({ key: "pinned namespace", value: "payments" });
  });
});

describe("k8s.get", () => {
  it("lists pods with ready containers, the real status, restarts and age", async () => {
    const h = start();
    const card = await h.call("k8s.get", { kind: "pods", namespace: "apps" });
    expect(card.columns).toEqual(["Name", "Ready", "Status", "Restarts", "Age", "Node"]);
    expect(card.rows).toEqual([
      ["web-1", "1/1", "Running", "0", "2d", "node-1"],
      ["worker-1", "0/1", "CrashLoopBackOff", "7", "2h", "node-1"],
    ]);
    expect(card.summary).toBe("2 pods");
    expect(calls(h.dir).at(-1)).toEqual([
      "get",
      "pods",
      "--context=dev",
      "--namespace=apps",
      "--output=json",
    ]);
  });

  it("resolves the current context first and always hands it to kubectl explicitly", async () => {
    const h = start();
    await h.call("k8s.get", { kind: "services" });
    expect(calls(h.dir).map((args) => args.slice(0, 2).join(" "))).toEqual([
      "config current-context",
      "get services",
    ]);
    expect(calls(h.dir)[1]).toContain("--context=dev");
  });

  it("adds a namespace column across every namespace", async () => {
    const h = start(
      {},
      {
        "get-pods.json": {
          items: [
            {
              metadata: {
                name: "a",
                namespace: "kube-system",
                creationTimestamp: "2026-01-01T00:00:00Z",
              },
              spec: { containers: [{}] },
              status: { phase: "Pending" },
            },
          ],
        },
      },
    );
    const card = await h.call("k8s.get", { kind: "pods", allNamespaces: true });
    expect(card.columns[0]).toBe("Namespace");
    expect(card.rows[0]?.slice(0, 3)).toEqual(["kube-system", "a", "0/1"]);
    expect(calls(h.dir).at(-1)).toContain("--all-namespaces");
  });

  it("shows deployments, services, events (newest first), nodes and namespaces", async () => {
    const h = start();
    expect((await h.call("k8s.get", { kind: "deployments" })).rows[0]).toEqual([
      "web",
      "2/3",
      "3",
      "2",
      "4d",
    ]);
    expect((await h.call("k8s.get", { kind: "services" })).rows[0]).toEqual([
      "web",
      "ClusterIP",
      "10.0.0.5",
      "<none>",
      "80/TCP",
      "4d",
    ]);
    const events = await h.call("k8s.get", { kind: "events" });
    expect(events.rows.map((row) => row[2])).toEqual(["BackOff", "Pulled"]);
    expect(events.rows[0]?.[3]).toBe("pod/worker-1");
    expect((await h.call("k8s.get", { kind: "nodes" })).rows[0]).toEqual([
      "node-1",
      "Ready",
      "control-plane",
      "v1.31.0",
      "20d",
    ]);
    expect((await h.call("k8s.get", { kind: "namespaces" })).rows.map((row) => row[0])).toEqual([
      "apps",
      "kube-system",
    ]);
    // Cluster-wide kinds take no namespace.
    expect(calls(h.dir).filter((args) => args[1] === "nodes")[0]).not.toContain("--namespace=apps");
  });

  it("the rows and cellChars settings change what comes back", async () => {
    const h = start({ rows: 1, cellChars: 10 });
    const card = await h.call("k8s.get", { kind: "events" });
    expect(card.rows).toHaveLength(1);
    expect(card.truncated).toBe(true);
    expect(card.rows[0]?.[4]).toBe("Back-off …");
    expect(card.text).toContain("Showing 1 of 2");
    h.nextConfig({ rows: 2, cellChars: 120 });
    const wide = await h.call("k8s.get", { kind: "events" });
    expect(wide.rows).toHaveLength(2);
    expect(wide.rows[0]?.[4]).toBe("Back-off restarting failed container");
  });

  it("refuses arguments that could pose as flags or are not names", async () => {
    const h = start();
    expect(await refusal(h.call("k8s.get", { kind: "pods", name: "--all-namespaces" }))).toContain(
      "name must be",
    );
    expect(await refusal(h.call("k8s.get", { kind: "pods", namespace: "-A" }))).toContain(
      "namespace must be",
    );
    expect(await refusal(h.call("k8s.get", { kind: "secrets" }))).toContain("kind is one of");
    expect(
      await refusal(h.call("k8s.get", { kind: "pods", namespace: "a", allNamespaces: true })),
    ).toContain("not both");
    expect(await refusal(h.call("k8s.get", { kind: "pods", extra: 1 }))).toContain(
      "Unknown argument",
    );
    expect(calls(h.dir).filter((args) => args[0] === "get")).toEqual([]);
  });

  it("explains a missing kubectl and a failed call", async () => {
    const { dir } = cluster();
    expect(
      await refusal(app(dir, "/no/such/kubectl").call("k8s.get", { kind: "pods", context: "dev" })),
    ).toContain("kubectl is not installed");
    const h = start({}, { "fail-get": "Error from server (Forbidden): pods is forbidden\n" });
    const message = await refusal(h.call("k8s.get", { kind: "pods" }));
    expect(message).toContain("Forbidden");
  });

  it("reports when no context is set", async () => {
    const h = start({}, { current: "" });
    expect(await refusal(h.call("k8s.get", { kind: "pods" }))).toContain(
      "No kubectl context is set",
    );
  });
});

describe("describe, logs and top", () => {
  it("describe passes the kind and name", async () => {
    const h = start();
    const card = await h.call("k8s.describe", { kind: "pods", name: "web-1", namespace: "apps" });
    expect(card.text).toContain("Status:       Running");
    expect(calls(h.dir).at(-1)).toEqual([
      "describe",
      "pods",
      "web-1",
      "--context=dev",
      "--namespace=apps",
    ]);
  });

  it("logs read the previous container, a duration and a tail; the end is kept", async () => {
    const h = start({ logLines: 40 });
    const previous = await h.call("k8s.logs", {
      pod: "worker-1",
      previous: true,
      since: "15m",
      container: "app",
    });
    expect(previous.text).toBe("panic: out of memory\n");
    expect(previous.summary).toBe("1 log line from worker-1 (previous container)");
    expect(calls(h.dir).at(-1)).toEqual([
      "logs",
      "worker-1",
      "--context=dev",
      "--container=app",
      "--previous",
      "--since=15m",
      "--tail=40",
    ]);
    await h.call("k8s.logs", { pod: "web-1", tail: 5 });
    expect(calls(h.dir).at(-1)).toContain("--tail=5");
    expect(await refusal(h.call("k8s.logs", { pod: "web-1", since: "1d" }))).toContain(
      "since must be",
    );
  });

  it("outputChars keeps the end of long logs", async () => {
    const lines = Array.from({ length: 200 }, (_, at) => `line ${at}`).join("\n");
    const h = start({ outputChars: 500 }, { "logs.txt": lines });
    const card = await h.call("k8s.logs", { pod: "web-1" });
    expect(card.truncated).toBe(true);
    expect(card.text).toContain("line 199");
    expect(card.text).not.toContain("line 1\n");
  });

  it("top shows pods and nodes", async () => {
    const h = start();
    expect((await h.call("k8s.top", {})).rows).toEqual([
      ["web-1", "12m", "64Mi"],
      ["worker-1", "250m", "512Mi"],
    ]);
    expect((await h.call("k8s.top", { kind: "nodes" })).rows[0]).toEqual([
      "node-1",
      "300m",
      "7%",
      "2048Mi",
      "26%",
    ]);
    expect(calls(h.dir).at(-1)).toEqual(["top", "nodes", "--context=dev", "--no-headers"]);
  });
});
