import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isPublicClientNode } from "@synthryn/sypi/sdk/protocol";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { Consumer, type Request } from "../src/consumer.ts";
import type { JobReport } from "../src/jobs.ts";
import type { Node } from "../src/nodes.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

/** A throwaway project and a folder of fake programs (put on the plugin's PATH with `path`). */
export function project(files: Record<string, string>, tools: Record<string, string> = {}) {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-db-migrations-")));
  boxes.push(root);
  const bin = join(root, ".fake-bin");
  mkdirSync(bin, { recursive: true });
  for (const [name, body] of Object.entries(tools)) {
    writeFileSync(join(bin, name), body);
    chmodSync(join(bin, name), 0o755);
  }
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return { root, bin, log: join(bin, "knex.log") };
}

/** The knex project: three migrations, the first two applied. */
export const KNEX_FILES = {
  "knexfile.js": "module.exports = { client: 'pg' };\n",
  "migrations/20240101_create_users.js":
    "exports.up = (k) => k.schema.createTable('users', (t) => t.increments());\nexports.down = (k) => k.schema.dropTable('users');\n",
  "migrations/20240102_add_posts.js":
    "exports.up = (k) => k.schema.createTable('posts', (t) => t.increments());\n",
  "migrations/20240103_add_idx.js":
    "exports.up = (k) => k.raw('create index idx on posts (id)');\n",
  ".env": "DATABASE_URL=postgres://app:secret-pw@localhost:5432/app_dev\n",
};

/** A stand-in for knex: logs its arguments, lists the state (all applied once `migrate:latest` ran) and runs. */
export const fakeKnex = `#!/bin/sh
echo "$@" >> "$0.log"
case "$1" in
  migrate:list)
    if [ -e "$0.applied" ]; then
      printf 'Using environment: development\\nFound 3 Completed Migration file/files.\\n20240101_create_users.js\\n20240102_add_posts.js\\n20240103_add_idx.js\\nNo Pending Migration files Found.\\n'
    else
      printf 'Using environment: development\\nFound 2 Completed Migration file/files.\\n20240101_create_users.js\\n20240102_add_posts.js\\nFound 1 Pending Migration file/files.\\n20240103_add_idx.js\\n'
    fi ;;
  migrate:latest) sleep 0.2; touch "$0.applied"; echo "Batch 2 run: 1 migrations"; echo "connecting to $DATABASE_URL" ;;
  migrate:rollback) echo "Batch 1 rolled back: 1 migrations" ;;
  migrate:make) echo "Created Migration: $2" ;;
  *) echo "unexpected $@" >&2; exit 9 ;;
esac
`;

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "db-migrations" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

/** A consumer over a fake host: settings come from `config`, published panels and effects are collected. */
export function app(root: string, config: unknown = null, refuseJobs = false) {
  const panels: { children: Node[]; fallback: string }[] = [];
  const effects: { kind: string; [key: string]: unknown }[] = [];
  let admitted: { kind: string; [key: string]: unknown } = { kind: "" };
  let revision = 0;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: config };
    if (method === "host.effect.admit") {
      admitted = params["effect"] as typeof admitted;
      effects.push(admitted);
      const delivery = (admitted as { delivery?: { view: never } }).delivery;
      if (delivery) {
        const view = delivery.view as { root: { children: Node[] }; fallback: { text: string } };
        if (!isPublicClientNode(view.root))
          throw new Error(`The host would refuse this tree: ${JSON.stringify(view.root)}`);
        panels.push({ children: view.root.children, fallback: view.fallback.text });
      }
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute") {
      if (admitted.kind === "job.register" && refuseJobs)
        return { status: "refused", reason: "not-authorized" };
      return { status: "completed", value: { revision: "v2", status: "started" } };
    }
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const consumer = new Consumer(instance, request, { registrationId: "r", revision: "v1" }, root);
  const scope = (run = "panel-run") =>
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
  const act = (nodeId: string, value: unknown) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope(),
      nodeId,
      value,
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  return {
    consumer,
    effects,
    panels,
    latest,
    call: (tool: string, input: unknown, remainingMs = 60000, signal?: AbortSignal) =>
      consumer.invoke("occ", scope("run"), tool, input as never, remainingMs, signal) as Promise<
        Record<string, unknown>
      >,
    command: (text = "") => consumer.command("occ", scope("run"), text),
    press: (nodeId: string) => act(nodeId, { kind: "press" }),
    choose: (nodeId: string, optionId: string) => act(nodeId, { kind: "choice", optionId }),
    type: (nodeId: string, text: string) => act(nodeId, { kind: "input", text }),
    nodes: () => flat(latest()),
    buttons: () => flat(latest()).flatMap((node) => (node.kind === "button" ? [node] : [])),
    texts: () => flat(latest()).flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    chips: () =>
      flat(latest()).flatMap((node) =>
        node.kind === "badges" ? node.items.map((item) => `${item.label}/${item.tone}`) : [],
      ),
    table: () => flat(latest()).flatMap((node) => (node.kind === "table" ? node.rows : [])),
    nextConfig: (next: unknown) => {
      config = next;
      revision++;
    },
  };
}

/** Polls until the condition holds; a slow machine gets the time, a broken one fails the test. */
export async function until(condition: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((done) => setTimeout(done, 20));
  }
}

export type Box = ReturnType<typeof app>;
const live: Box[] = [];
/** Every plugin started with `track` has its running commands stopped. */
export const closeAll = () => live.splice(0).forEach((item) => item.consumer.jobs.shutdown());
export const track = (box: Box): Box => {
  live.push(box);
  return box;
};

/** A running plugin over a knex project with the fake knex; the host's job reports are collected. */
export function start(
  config: Record<string, unknown> = {},
  files: Record<string, string> = KNEX_FILES,
  knex = fakeKnex,
) {
  const { root, bin, log } = project(files, { knex });
  const box = track(app(root, { path: [bin], ...config }));
  const reports: JobReport[] = [];
  box.consumer.attachHost((report) => void reports.push(report));
  return { ...box, root, bin, log, reports };
}
