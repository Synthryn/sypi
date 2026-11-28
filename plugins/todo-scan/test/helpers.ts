import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PluginHostInstance, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { Consumer, type Request } from "../src/consumer.ts";
import type { Node } from "../src/panel.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

/** A throwaway workspace; `repo` commits the files with the given author date (ISO). */
export function project(files: Record<string, string>, repo?: { date: string }): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-todo-scan-")));
  boxes.push(root);
  write(root, files);
  if (repo) {
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=Ada", "-c", "user.email=a@a", ...args], {
        cwd: root,
        stdio: "ignore",
        env: { ...process.env, GIT_AUTHOR_DATE: repo.date, GIT_COMMITTER_DATE: repo.date },
      });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "first");
  }
  return root;
}

export function write(root: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "todo-scan" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

interface Published {
  viewId: string;
  root: Node;
}

/** A consumer over a fake host: settings come from `config`, published views and effects are collected. */
export function app(root: string, config: unknown = null, now = Date.parse("2026-06-01")) {
  const published: Published[] = [];
  const effects: { kind: string; [key: string]: unknown }[] = [];
  let revision = 0;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: config };
    if (method === "host.effect.admit") {
      const effect = params["effect"] as { kind: string; delivery?: { view: never } };
      effects.push(effect);
      if (effect.delivery) {
        const view = effect.delivery.view as { scope: { viewId: string }; root: Node };
        published.push({ viewId: view.scope.viewId, root: view.root });
      }
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute") {
      const last = effects.at(-1);
      return {
        status: "completed",
        value: last?.kind === "workspace.open" ? { status: "requested" } : { revision: "v2" },
      };
    }
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const consumer = new Consumer(
    instance,
    request,
    {
      panel: { registrationId: "p", revision: "v1" },
      status: { registrationId: "s", revision: "v1" },
    },
    root,
    () => now,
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
  const latest = (viewId: string) => published.findLast((view) => view.viewId === viewId)?.root;
  const panel = () => {
    const node = latest("todo-scan");
    return node?.kind === "group" ? node.children : [];
  };
  const action = (nodeId: string, value: unknown) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope(),
      nodeId,
      value,
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  return {
    consumer,
    effects,
    panel,
    status: () => latest("todo-scan-status"),
    call: (input: unknown) =>
      consumer.invoke("occ", scope("run"), "todos.scan", input as never) as Promise<{
        summary: string;
        count: number;
        rows: string[][];
        truncated: boolean;
      }>,
    command: (text?: string) => consumer.command("occ", scope(), text),
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    type: (text: string) => action("filter", { kind: "input", text }),
    pick: (optionId: string) => action("tag", { kind: "choice", optionId }),
    /** The agent's run ended. */
    settled: () =>
      consumer.observe({
        occurrenceId: "occ",
        event: { phase: "run.settled", context: { kind: "operation", scope: scope("run") } },
      } as never),
    /** The user's message is about to go out. */
    message: () =>
      consumer.hook("occ", {
        phase: "message.before_request",
        requestId: "r",
        instructions: [],
        scope: scope("run"),
      } as never),
    texts: () => flat(panel()).flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    groups: () => flat(panel()).flatMap((node) => (node.kind === "group" ? [node.label] : [])),
    buttons: () => flat(panel()).flatMap((node) => (node.kind === "button" ? [node] : [])),
    nextConfig: (next: unknown) => {
      config = next;
      revision++;
    },
  };
}
