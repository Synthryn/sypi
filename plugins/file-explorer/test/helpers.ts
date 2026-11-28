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

/** A throwaway workspace holding the given files; `repo` makes it a git repository with them committed. */
export function project(files: Record<string, string>, repo = false): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-file-explorer-")));
  boxes.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  if (repo) {
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        cwd: root,
        stdio: "ignore",
      });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "first");
  }
  return root;
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "file-explorer" },
} as unknown as PluginHostInstance;

interface Published {
  readonly delivery: {
    readonly view: {
      readonly root: { readonly children: Node[] };
      readonly fallback: { readonly text: string };
    };
  };
}
const isPublished = (effect: unknown): effect is Published =>
  typeof effect === "object" && effect !== null && "delivery" in effect;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

/** A consumer over a fake host: settings come from `config`, published panels are collected. */
export function app(root: string, config: unknown = null) {
  const panels: { children: Node[]; fallback: string }[] = [];
  let revision = 0;
  let now = 1_000_000_000_000;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: config };
    if (method === "host.effect.admit") {
      const effect = params["effect"];
      if (isPublished(effect))
        panels.push({
          children: effect.delivery.view.root.children,
          fallback: effect.delivery.view.fallback.text,
        });
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute") return { status: "completed", value: { revision: "v2" } };
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const consumer = new Consumer(
    instance,
    request,
    { registrationId: "r", revision: "v1" },
    root,
    undefined,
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
  const latest = () => panels.at(-1)?.children ?? [];
  const action = (nodeId: string, value: unknown) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope(),
      nodeId,
      value,
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  const tree = () => {
    const node = flat(latest()).find((item) => item.kind === "choice");
    return node?.kind === "choice" ? node : undefined;
  };
  return {
    consumer,
    panels,
    latest,
    command: (text?: string) => consumer.command("occ", scope(), text),
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    pick: (optionId: string) => action("tree", { kind: "choice", optionId }),
    type: (text: string) => action("filter", { kind: "input", text }),
    /** The agent is about to edit `path`. */
    edit: (path: string) =>
      consumer.hook("occ", {
        phase: "tool.before_effect",
        batchId: "b",
        tool: { kind: "edit", path },
        scope: scope("run"),
      } as never),
    /** The next model request. */
    request: () =>
      consumer.hook("occ", {
        phase: "model.before_request",
        requestId: "r",
        instructions: [],
        scope: scope("run"),
      } as never),
    advance: (ms: number) => void (now += ms),
    /** The tree's rows as drawn, without the indentation. */
    rows: () => tree()?.options.map((option) => option.label.trim()) ?? [],
    ids: () => tree()?.options.map((option) => option.id) ?? [],
    selected: () => tree()?.selectedId ?? null,
    buttons: () => flat(latest()).flatMap((node) => (node.kind === "button" ? [node.nodeId] : [])),
    texts: () => flat(latest()).flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    nextConfig: (next: unknown) => {
      config = next;
      revision++;
    },
  };
}
