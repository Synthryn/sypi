import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isPublicClientNode } from "sypi/sdk/protocol";
import type { PluginHostInstance, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { Consumer } from "../src/consumer.ts";
import { Host, type Request } from "../src/host.ts";
import type { Node } from "../src/nodes.ts";
import { Publisher } from "../src/publish.ts";
import type { Result } from "../src/result.ts";
import { Tails, type JobReport } from "../src/tails.ts";

export const APP_LOG = [
  "2026-11-28T10:00:00Z INFO server started on port 8080",
  "2026-11-28T10:00:05Z ERROR db connection refused 10.0.0.5:5432",
  "    at connect (db.js:42)",
  "2026-11-28T10:00:15Z WARN slow request took 2300ms",
  '{"time":"2026-11-28T10:01:00Z","level":"error","msg":"charge failed","order":17,"reason":"card declined"}',
  "2026-11-28T10:02:00Z DEBUG cache warm",
  "2026-11-28T10:03:00Z ERROR login failed password=hunter2 for user bob",
  "",
].join("\n");

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

/** A throwaway workspace holding `files` (path to text). */
export function project(files: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-tail-")));
  boxes.push(root);
  for (const [path, text] of Object.entries({ "logs/app.log": APP_LOG, ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "log-tail" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

interface Published {
  scope: { viewId: string };
  root: Node & { children: Node[] };
  fallback: { text: string };
}

/** A consumer over a fake host: settings come from `config`. */
export function app(root: string, config: Record<string, unknown> = {}, refuseJobs = false) {
  let current = config;
  let revision = 0;
  const panels: Node[][] = [];
  const effects: { kind: string; [key: string]: unknown }[] = [];
  let admitted = "";
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: current };
    if (method === "host.effect.admit") {
      const effect = params["effect"] as { kind: string; delivery?: { view: Published } };
      effects.push(effect);
      admitted = effect.kind;
      const view = effect.delivery?.view;
      if (view && !isPublicClientNode(view.root))
        throw new Error(`The host would refuse this tree: ${JSON.stringify(view.root)}`);
      if (view) panels.push(view.root.children);
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute")
      return admitted === "job.register" && refuseJobs
        ? { status: "refused", reason: "not-authorized" }
        : { status: "completed", value: { revision: "v2" } };
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const tails = new Tails(20);
  const reports: JobReport[] = [];
  tails.notify = (report) => void reports.push(report);
  const host = new Host(instance, request);
  const consumer = new Consumer(
    host,
    root,
    tails,
    new Publisher(
      host,
      { panel: { registrationId: "r", revision: "v1" } },
      { badges: true, table: true, code: true },
    ),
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
  const latest = () => panels.at(-1) ?? [];
  return {
    consumer,
    tails,
    reports,
    effects,
    panels,
    latest,
    read: (input: unknown = {}) =>
      consumer.invoke("occ", scope(), "tail.read", input as never) as unknown as Promise<Result>,
    command: (text = "") => consumer.command("occ", scope("panel"), text),
    press: (nodeId: string) =>
      consumer.action({
        occurrenceId: "occ",
        scope: scope("panel"),
        nodeId,
        value: { kind: "press" },
      } as PluginHostMethodMap["plugin.view.action"]["params"]),
    texts: () => flat(latest()).flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    buttons: () => flat(latest()).flatMap((node) => (node.kind === "button" ? [node.nodeId] : [])),
    labels: () => flat(latest()).flatMap((node) => (node.kind === "button" ? [node.label] : [])),
    tableRows: () => flat(latest()).flatMap((node) => (node.kind === "table" ? node.rows : [])),
    code: () => flat(latest()).flatMap((node) => (node.kind === "code" ? [node.text] : [])),
    badges: () =>
      flat(latest()).flatMap((node) =>
        node.kind === "badges" ? node.items.map((item) => item.label) : [],
      ),
    setConfig: (next: Record<string, unknown>) => {
      current = next;
      revision++;
    },
  };
}

/** Polls until the condition holds. */
export async function until(condition: () => boolean, ms = 10000) {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await sleep(20);
  }
}
