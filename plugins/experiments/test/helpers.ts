import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHostInstance, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { Consumer, type Request } from "../src/consumer.ts";
import { Engine } from "../src/engine.ts";
import type { Node } from "../src/panel.ts";
import { Store } from "../src/store.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
export const gitOf = git;

/** The benchmark: prints the number in `value.txt` as the metric, and fails when `fail.txt` exists. */
export const BENCH = [
  "if [ -f fail.txt ]; then echo broken >&2; exit 4; fi",
  "echo METRIC latency_ms=$(cat value.txt)",
  "echo METRIC memory_mb=64",
  "echo ASI idea=run-$EXPERIMENT_RUN",
].join("; ");

/** A throwaway git repository with one commit (value.txt = 100) and an untracked notes file. */
export function repo(): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-experiments-")));
  boxes.push(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "t@example.com");
  git(root, "config", "user.name", "T");
  writeFileSync(join(root, "value.txt"), "100\n");
  writeFileSync(join(root, "app.ts"), "export const speed = 1;\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "start");
  writeFileSync(join(root, "scratch.md"), "mine\n");
  return root;
}

export const data = () => {
  const dir = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-experiments-data-")));
  boxes.push(dir);
  return dir;
};

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "experiments" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

export type App = ReturnType<typeof app>;

/** A consumer over a fake host: settings come from `config`, published panels are collected. */
export function app(root: string, config: unknown = null) {
  const panels: { children: Node[]; fallback: string }[] = [];
  let revision = 0;
  const store = new Store(data(), root);
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: config };
    if (method === "host.effect.admit") {
      const delivery = (params["effect"] as { delivery?: { view: never } }).delivery;
      if (delivery) {
        const view = delivery.view as { root: { children: Node[] }; fallback: { text: string } };
        panels.push({ children: view.root.children, fallback: view.fallback.text });
      }
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute") return { status: "completed", value: { revision: "v2" } };
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const consumer = new Consumer(
    instance,
    request,
    { registrationId: "r", revision: "v1" },
    new Engine(store, root),
  );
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
  return {
    consumer,
    store,
    panels,
    latest,
    call: (tool: string, input: unknown, remainingMs = 60000, signal?: AbortSignal) =>
      consumer.invoke("occ", scope("run"), tool, input as never, remainingMs, signal) as Promise<
        Record<string, unknown>
      >,
    command: (text = "") => consumer.command("occ", scope(), text),
    press: (nodeId: string) =>
      consumer.action({
        occurrenceId: "occ",
        scope: scope(),
        nodeId,
        value: { kind: "press" },
      } as PluginHostMethodMap["plugin.view.action"]["params"]),
    hook: (instructions: string[] = []) =>
      consumer.hook("occ", {
        phase: "model.before_request",
        requestId: "r1",
        instructions,
        scope: scope("run"),
      } as never),
    texts: () => flat(latest()).flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    buttons: () => flat(latest()).flatMap((node) => (node.kind === "button" ? [node.nodeId] : [])),
    nextConfig: (next: unknown) => {
      config = next;
      revision++;
    },
  };
}

/** Opens a session on the standard benchmark. */
export const OPEN = { name: "Speed", command: BENCH, metric: "latency_ms", unit: "ms" };
