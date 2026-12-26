import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { getPublicClientNodeInteractions } from "../../../packages/protocol/src/public-session-nodes.ts";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import type { Card } from "../src/card.ts";
import { Consumer } from "../src/consumer.ts";
import type { Request } from "../src/host.ts";
import type { Node } from "../src/panel.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

/** A throwaway folder: the workspace, and next to it the fake kubectl with its fixtures and call log. */
export function folder(): string {
  const dir = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-kubernetes-")));
  boxes.push(dir);
  return dir;
}

/**
 * A stand-in for kubectl: answers from `<dir>/fixtures/*`, appends every call's arguments to
 * `<dir>/calls.log` as one JSON line, and fails like kubectl when told to (`fail-<verb>` files).
 */
const FAKE = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = path.dirname(process.argv[1]);
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, "calls.log"), JSON.stringify(args) + "\\n");
const fixture = (name) => { try { return fs.readFileSync(path.join(dir, "fixtures", name), "utf8"); } catch { return undefined; } };
const [verb, second] = args;
const hang = fixture("hang-" + verb) !== undefined;
if (hang) { fs.writeFileSync(path.join(dir, "hanging.pid"), String(process.pid)); setInterval(() => {}, 1000); return; }
const failure = fixture("fail-" + verb);
if (failure !== undefined) { process.stderr.write(failure); process.exit(1); }
const out = (text, code = 0) => { process.stdout.write(text); process.exit(code); };
if (verb === "config" && second === "current-context") {
  const current = (fixture("current") ?? "").trim();
  if (current === "") { process.stderr.write("error: current-context is not set\\n"); process.exit(1); }
  out(current + "\\n");
}
if (verb === "config" && second === "view") out(fixture("contexts.json") ?? "{}");
if (verb === "get") out(fixture("get-" + second + ".json") ?? "{\\"items\\":[]}");
if (verb === "describe") out(fixture("describe.txt") ?? "Name: web\\n");
if (verb === "logs") out(fixture(args.includes("--previous") ? "logs-previous.txt" : "logs.txt") ?? "");
if (verb === "top") out(fixture("top-" + second + ".txt") ?? "");
if (verb === "diff") { const d = fixture("diff.txt"); out(d ?? "", d === undefined ? 0 : 1); }
out(fixture(verb + ".txt") ?? verb + " ok\\n");
`;

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

export const CONTEXTS = {
  "current-context": "dev",
  contexts: [
    { name: "dev", context: { cluster: "dev-cluster", namespace: "apps" } },
    { name: "prod-eu", context: { cluster: "prod-cluster" } },
  ],
};
const meta = (name: string, hours: number, namespace = "apps") => ({
  name,
  namespace,
  creationTimestamp: hoursAgo(hours),
});
const pod = (name: string, hours: number, status: object, restarts = 0) => ({
  metadata: meta(name, hours),
  spec: { nodeName: "node-1", containers: [{ name: "app" }] },
  status: {
    phase: "Running",
    containerStatuses: [{ ready: true, restartCount: restarts, ...status }],
  },
});
export const FIXTURES: Record<string, unknown> = {
  "contexts.json": CONTEXTS,
  "get-pods.json": {
    items: [
      pod("web-1", 50, { state: { running: {} } }),
      pod("worker-1", 2, { ready: false, state: { waiting: { reason: "CrashLoopBackOff" } } }, 7),
    ],
  },
  "get-deployments.json": {
    items: [
      {
        metadata: meta("web", 100),
        spec: { replicas: 3 },
        status: { readyReplicas: 2, updatedReplicas: 3, availableReplicas: 2 },
      },
    ],
  },
  "get-services.json": {
    items: [
      {
        metadata: meta("web", 100),
        spec: { type: "ClusterIP", clusterIP: "10.0.0.5", ports: [{ port: 80, protocol: "TCP" }] },
        status: {},
      },
    ],
  },
  "get-events.json": {
    items: [
      {
        metadata: meta("e1", 3),
        lastTimestamp: hoursAgo(3),
        type: "Normal",
        reason: "Pulled",
        involvedObject: { kind: "Pod", name: "web-1" },
        message: "Image pulled",
      },
      {
        metadata: meta("e2", 1),
        lastTimestamp: hoursAgo(1),
        type: "Warning",
        reason: "BackOff",
        involvedObject: { kind: "Pod", name: "worker-1" },
        message: "Back-off restarting failed container",
      },
    ],
  },
  "get-nodes.json": {
    items: [
      {
        metadata: {
          name: "node-1",
          creationTimestamp: hoursAgo(500),
          labels: { "node-role.kubernetes.io/control-plane": "" },
        },
        status: {
          conditions: [{ type: "Ready", status: "True" }],
          nodeInfo: { kubeletVersion: "v1.31.0" },
        },
      },
    ],
  },
  "get-namespaces.json": {
    items: [
      { metadata: { name: "apps", creationTimestamp: hoursAgo(900) }, status: { phase: "Active" } },
      {
        metadata: { name: "kube-system", creationTimestamp: hoursAgo(900) },
        status: { phase: "Active" },
      },
    ],
  },
  "describe.txt": "Name:         web-1\nStatus:       Running\nEvents:       <none>\n",
  "logs.txt": "starting\nlistening on 8080\n",
  "logs-previous.txt": "panic: out of memory\n",
  "top-pods.txt": "web-1   12m   64Mi\nworker-1   250m   512Mi\n",
  "top-nodes.txt": "node-1   300m   7%   2048Mi   26%\n",
  "apply.txt": "deployment.apps/web configured\nservice/web unchanged\n",
  "diff.txt":
    "diff -u -N /tmp/LIVE-123/apps.v1.Deployment.apps.web /tmp/MERGED-456/apps.v1.Deployment.apps.web\n--- /tmp/LIVE-123/apps.v1.Deployment.apps.web\t2026-01-01 10:00:00\n+++ /tmp/MERGED-456/apps.v1.Deployment.apps.web\t2026-01-01 10:00:01\n@@ -1,3 +1,3 @@\n-  replicas: 2\n+  replicas: 3\n   image: web:1\n",
  current: "dev\n",
};

export function cluster(fixtures: Record<string, unknown> = {}): { dir: string; kubectl: string } {
  const dir = folder();
  const bin = join(dir, "bin");
  mkdirSync(join(bin, "fixtures"), { recursive: true });
  const kubectl = join(bin, "kubectl");
  writeFileSync(kubectl, FAKE);
  chmodSync(kubectl, 0o755);
  const all: Record<string, unknown> = { ...FIXTURES, ...fixtures };
  for (const [name, body] of Object.entries(all)) {
    if (body === undefined) continue;
    mkdirSync(dirname(join(bin, "fixtures", name)), { recursive: true });
    writeFileSync(
      join(bin, "fixtures", name),
      typeof body === "string" ? body : JSON.stringify(body),
    );
  }
  return { dir, kubectl };
}

export const calls = (dir: string): string[][] => {
  try {
    return readFileSync(join(dir, "bin", "calls.log"), "utf8")
      .trim()
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as string[]);
  } catch {
    return [];
  }
};
/** The calls that changed (or could change) the cluster. */
export const writes = (dir: string) =>
  calls(dir).filter(
    (args) =>
      ["rollout", "scale", "delete", "apply"].includes(args[0] ?? "") && args[1] !== "status",
  );

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);
export const texts = (nodes: readonly Node[]) =>
  flat(nodes).flatMap((node) => (node.kind === "text" ? [node.text] : []));

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "kubernetes" },
} as unknown as PluginHostInstance;

/** A consumer over a fake host: settings come from `config`, published panels and status are collected. */
export function app(dir: string, kubectl: string, config: Record<string, unknown> = {}) {
  let settings: Record<string, unknown> = { kubectl, ...config };
  const panels: { children: Node[]; fallback: string; required: string[] }[] = [];
  const statuses: { text: string; tone: string }[] = [];
  let revision = 0;
  /** What the user answers to a confirmation; `asks` collects the questions. */
  const answer = { yes: false };
  const asks: string[] = [];
  let admitted = "";
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: settings };
    if (method === "host.effect.admit") {
      const effect = params["effect"] as { kind: string; message?: string };
      admitted = effect.kind;
      if (effect.kind === "dialog.ask") asks.push(effect.message ?? "");
      const delivery = (params["effect"] as { delivery?: { view: never } }).delivery;
      if (delivery) {
        const view = delivery.view as {
          root: {
            kind: string;
            children?: Node[];
            items?: { label: string; tone: string }[];
            text?: string;
          };
          fallback: { text: string };
          requiredInteractions: string[];
          scope: { viewId: string };
        };
        // What the host checks of a publication: a valid tree that uses exactly the interactions declared.
        const used = getPublicClientNodeInteractions(view.root);
        if (used === null || used.toSorted().join() !== view.requiredInteractions.toSorted().join())
          throw new Error(
            `invalid view: ${JSON.stringify(view.requiredInteractions)} vs ${JSON.stringify(used)}`,
          );
        if (view.scope.viewId === "k8s-status")
          statuses.push({
            text:
              view.root.kind === "badges"
                ? (view.root.items?.[0]?.label ?? "")
                : (view.root.text ?? ""),
            tone: view.root.kind === "badges" ? (view.root.items?.[0]?.tone ?? "") : "neutral",
          });
        else
          panels.push({
            children: view.root.children ?? [],
            fallback: view.fallback.text,
            required: view.requiredInteractions,
          });
      }
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute" && admitted === "dialog.ask")
      return {
        status: "completed",
        value: { outcome: "answered", selected: [], text: null, confirmed: answer.yes },
      };
    if (method === "host.effect.execute")
      return { status: "completed", value: { revision: `v${++revision}` } };
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const registration = { registrationId: "r", revision: "v1" };
  const consumer = new Consumer(
    instance,
    request,
    { panel: registration, status: registration },
    join(dir, "ws"),
  );
  const scope = (run = "run") =>
    ({
      runtimeId: "runtime",
      historyId: "history",
      sessionId: "session",
      profileId: "profile",
      runId: run,
      operationId: "op",
      generation: "generation",
      configRevision: `rev-${revision}`,
    }) as PluginHostScope;
  const latest = () => panels.at(-1)?.children ?? [];
  const act = (nodeId: string, value: object) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope("panel"),
      nodeId,
      value,
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  return {
    consumer,
    answer,
    asks,
    panels,
    statuses,
    latest,
    call: (tool: string, input: unknown, signal?: AbortSignal) =>
      consumer.invoke("occ", scope(), tool, input as never, signal) as unknown as Promise<Card>,
    /** The text an approval card shows for a call. */
    preview: async (tool: string, input: unknown, signal?: AbortSignal) =>
      JSON.stringify(
        await consumer.invoke("occ", scope(), `${tool}.preview`, input as never, signal),
      ),
    command: (text?: string) => consumer.command("occ", scope("panel"), text),
    press: (nodeId: string) => act(nodeId, { kind: "press" }),
    choose: (nodeId: string, optionId: string) => act(nodeId, { kind: "choice", optionId }),
    type: (nodeId: string, text: string) => act(nodeId, { kind: "input", text }),
    message: () =>
      consumer.observe({
        occurrenceId: "occ",
        event: { phase: "message.committed", context: { kind: "operation", scope: scope() } },
      } as unknown as PluginHostMethodMap["plugin.observe"]["params"]),
    request: (run: string) =>
      consumer.hook("occ", {
        phase: "model.before_request",
        requestId: "r",
        instructions: [],
        scope: { ...scope(), runId: run },
      } as never),
    nextConfig: (next: Record<string, unknown>) => {
      settings = { kubectl, ...next };
      revision++;
    },
    texts: () => texts(latest()),
    nodes: () => flat(latest()),
  };
}
export type Harness = ReturnType<typeof app>;

export async function refusal(call: Promise<unknown>): Promise<string> {
  const failed = await call.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(failed instanceof Error)) throw new Error("the call was expected to fail");
  return failed.message;
}

export function manifest(
  dir: string,
  name = "web.yaml",
  body = "kind: Deployment\nspec:\n  replicas: 3\n",
): string {
  mkdirSync(join(dir, "ws"), { recursive: true });
  writeFileSync(join(dir, "ws", name), body);
  return name;
}
