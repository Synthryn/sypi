import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { app, calls, cleanup, cluster, manifest, type Harness } from "./helpers.ts";

afterEach(cleanup);
const start = (config: Record<string, unknown> = {}, fixtures: Record<string, unknown> = {}) => {
  const { dir, kubectl } = cluster(fixtures);
  return { dir, ...app(dir, kubectl, config) };
};
const table = (h: Harness) => h.nodes().find((node) => node.kind === "table");
const badges = (h: Harness) => h.nodes().find((node) => node.kind === "badges");
const choice = (h: Harness, id: string) =>
  h.nodes().find((node) => node.kind === "choice" && node.nodeId === id);

describe("/k8s", () => {
  it("shows where it looks and the pods as a table", async () => {
    const h = start();
    await h.command();
    expect(badges(h)).toMatchObject({
      items: [
        { label: "dev", tone: "info" },
        { label: "apps", tone: "neutral" },
      ],
    });
    expect(table(h)).toMatchObject({
      columns: [
        { label: "Name" },
        { label: "Ready" },
        { label: "Status" },
        { label: "Restarts" },
        { label: "Age" },
        { label: "Node" },
      ],
      rows: [
        ["web-1", "1/1", "Running", "0", "2d", "node-1"],
        ["worker-1", "0/1", "CrashLoopBackOff", "7", "2h", "node-1"],
      ],
    });
    expect(h.panels.at(-1)?.required.toSorted()).toEqual([
      "badges",
      "button",
      "choice",
      "group",
      "input",
      "table",
    ]);
  });

  it("draws a protected context in the danger tone with a marker", async () => {
    const h = start({ context: "prod-eu", namespace: "payments" });
    await h.command();
    expect(badges(h)).toMatchObject({
      items: [
        { label: "prod-eu", tone: "danger" },
        { label: "payments", tone: "neutral" },
        { label: "protected", tone: "danger" },
        { label: "pinned by settings", tone: "neutral" },
      ],
    });
    // A pin leaves nothing to choose.
    expect(choice(h, "context")).toBeUndefined();
    expect(choice(h, "namespace")).toBeUndefined();
  });

  it("choosing a context looks at that context, and its namespaces", async () => {
    const h = start();
    await h.command();
    expect(choice(h, "context")).toMatchObject({
      selectedId: "dev",
      options: [{ id: "dev" }, { id: "prod-eu" }],
    });
    const before = calls(h.dir).length;
    await h.choose("context", "prod-eu");
    expect(choice(h, "context")).toMatchObject({ selectedId: "prod-eu" });
    expect(badges(h)).toMatchObject({
      items: [{ label: "prod-eu", tone: "danger" }, {}, { label: "protected" }],
    });
    const gets = calls(h.dir)
      .slice(before)
      .filter((args) => args[0] === "get");
    expect(gets).toHaveLength(2);
    expect(gets.every((args) => args.includes("--context=prod-eu"))).toBe(true);
  });

  it("choosing a namespace or all of them, and another resource", async () => {
    const h = start();
    await h.command();
    expect(choice(h, "namespace")).toMatchObject({
      selectedId: "apps",
      options: [{ id: "*" }, { id: "apps" }, { id: "kube-system" }],
    });
    const pods = () =>
      calls(h.dir)
        .filter((args) => args[1] === "pods")
        .at(-1);
    await h.choose("namespace", "kube-system");
    expect(pods()).toContain("--namespace=kube-system");
    await h.choose("namespace", "*");
    expect(pods()).toContain("--all-namespaces");
    expect((table(h) as { columns: { label: string }[] }).columns[0]?.label).toBe("Namespace");
    await h.choose("kind", "deployments");
    expect(table(h)).toMatchObject({ rows: [["apps", "web", "2/3", "3", "2", "4d"]] });
    expect(choice(h, "kind")).toMatchObject({ selectedId: "deployments" });
  });

  it("/k8s <kind> picks the resource", async () => {
    const h = start();
    await h.command("events");
    expect(choice(h, "kind")).toMatchObject({ selectedId: "events" });
    await expect(h.command("secrets")).rejects.toThrow("Use /k8s");
  });

  it("panelRows limits the table and says how many are left", async () => {
    const h = start({ panelRows: 1 });
    await h.command();
    expect(table(h)).toMatchObject({ rows: [["web-1", "1/1", "Running", "0", "2d", "node-1"]] });
    expect(h.texts().join("\n")).toContain("… 1 more");
    h.nextConfig({ panelRows: 5 });
    await h.press("refresh");
    expect((table(h) as { rows: string[][] }).rows).toHaveLength(2);
  });

  it("shows a sentence when there is nothing, and kubectl's complaint when it fails", async () => {
    const empty = start({}, { "get-pods.json": { items: [] } });
    await empty.command();
    expect(empty.texts().join("\n")).toContain("No pods here.");
    const broken = start({}, { "fail-get": "Error from server (Forbidden): nope\n" });
    await broken.command();
    expect(broken.texts().join("\n")).toContain("Forbidden");
    expect(broken.panels.at(-1)?.fallback).toContain("Forbidden");
  });

  it("describes what is typed as kind/name", async () => {
    const h = start();
    await h.command();
    await h.type("describe", "pods/web-1");
    expect(h.nodes().find((node) => node.kind === "code")).toMatchObject({
      text: expect.stringContaining("Status:       Running"),
    });
    expect(calls(h.dir).filter((args) => args[0] === "describe")[0]).toEqual([
      "describe",
      "pods",
      "web-1",
      "--context=dev",
    ]);
    await h.type("describe", "nonsense");
    expect(h.texts().join("\n")).toContain("Type kind/name");
  });

  it("diffs a manifest as a diff node, and says when nothing differs", async () => {
    const h = start();
    const file = manifest(h.dir);
    await h.command(`diff ${file}`);
    const node = h.nodes().find((item) => item.kind === "diff");
    expect(node).toMatchObject({ label: file, text: expect.stringContaining("+  replicas: 3") });
    expect(JSON.stringify(node)).not.toContain("k8s.apply");
    expect(h.panels.at(-1)?.required).toContain("diff");
    const same = start({}, { "diff.txt": undefined });
    await same.command(`diff ${manifest(same.dir)}`);
    expect(same.texts().join("\n")).toContain("the cluster already matches this manifest");
    writeFileSync(join(h.dir, "escape.yaml"), "kind: Pod\n");
    await h.type("diff-path", "../escape.yaml");
    expect(h.texts().join("\n")).toContain("outside the workspace");
  });

  it("never offers a change: no apply, scale or delete control", async () => {
    const h = start({ context: "prod-eu" });
    await h.command();
    expect(h.nodes().flatMap((node) => (node.kind === "button" ? [node.nodeId] : []))).toEqual([
      "refresh",
    ]);
  });
});
