import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PluginHostInstance, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { Consumer, type Request } from "../src/consumer.ts";
import type { Node } from "../src/panel.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

export function write(root: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** A throwaway workspace holding the files. */
export function project(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-i18n-")));
  boxes.push(root);
  write(root, files);
  return root;
}

export const read = (root: string, path: string) => readFileSync(join(root, path), "utf8");

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "i18n" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

interface Published {
  viewId: string;
  root: Node;
}
export interface Spec {
  kind: string;
  [key: string]: unknown;
}

export interface Options {
  /** What the host answers to `workspace.write`: it applies the change like the real one, or refuses. */
  deny?: string;
  /** The child translator: the task it is given, its reply. */
  translator?: (task: string) => string;
  /** Child roles the host offers. */
  roles?: string[];
}

/** What the host does for a write: check the digest, replace the one place or the whole file. */
function applied(spec: Spec) {
  const path = String(spec["path"]);
  const before = existsSync(path) ? readFileSync(path, "utf8") : null;
  const digest = before === null ? null : createHash("sha256").update(before).digest("hex");
  if (digest !== spec["expectedDigest"]) throw new Error("file-changed");
  const oldText = spec["oldText"] as string | undefined;
  if (oldText !== undefined) {
    if (
      before === null ||
      before.indexOf(oldText) !== before.lastIndexOf(oldText) ||
      !before.includes(oldText)
    )
      throw new Error("patch-does-not-match-once");
    writeFileSync(
      path,
      before.replace(oldText, () => String(spec["newText"])),
    );
  } else writeFileSync(path, String(spec["newText"]));
  return { status: "written" };
}

/** A consumer over a fake host: settings come from `config`; views and effects are collected; writes land on disk. */
export function app(root: string, config: unknown = null, options: Options = {}) {
  const published: Published[] = [];
  const effects: Spec[] = [];
  let revision = 0;
  let task = "";
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: config };
    if (method === "host.effect.admit") {
      const effect = params["effect"] as Spec & {
        delivery?: { view: { scope: { viewId: string }; root: Node } };
      };
      effects.push(effect);
      if (effect.delivery)
        published.push({
          viewId: effect.delivery.view.scope.viewId,
          root: effect.delivery.view.root,
        });
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute") {
      const last = effects.at(-1) as Spec;
      switch (last.kind) {
        case "workspace.open":
          return { status: "completed", value: { status: "requested" } };
        case "workspace.write":
          return options.deny === undefined
            ? { status: "completed", value: applied(last) }
            : { status: "denied", reason: options.deny };
        case "child.roles":
          return {
            status: "completed",
            value: {
              contextRevision: "ctx",
              roles: (options.roles ?? ["translator"]).map((roleId) => ({
                roleId,
                revision: "r1",
              })),
              effectiveLimits: { active: 2, total: 16 },
            },
          };
        case "child.start":
          task = String(last["task"]);
          return { status: "completed", value: { child: { execution: { runId: "child" } } } };
        case "child.await":
          return {
            status: "completed",
            value: {
              lifecycle: "terminal",
              outcome: "completed",
              result: { text: options.translator?.(task) ?? "" },
            },
          };
        case "child.delegate":
          return { status: "completed", value: { status: "started" } };
        default:
          return { status: "completed", value: { revision: "v2" } };
      }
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
    const node = latest("i18n");
    return node?.kind === "group" ? node.children : [];
  };
  const action = (nodeId: string, value: unknown) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope(),
      nodeId,
      value,
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  const call = (tool: string, input: unknown) =>
    consumer.invoke("occ", scope("run"), tool, input as never) as Promise<{
      summary: string;
      count: number;
      columns: string[];
      rows: string[][];
      truncated: boolean;
      written?: number;
    }>;
  return {
    consumer,
    effects,
    panel,
    status: () => latest("i18n-status"),
    check: (input: unknown = {}) => call("i18n.check", input),
    sync: (input: unknown) => call("i18n.sync", input),
    command: (text?: string) => consumer.command("occ", scope(), text),
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    type: (text: string) => action("filter", { kind: "input", text }),
    pick: (nodeId: string, optionId: string) => action(nodeId, { kind: "choice", optionId }),
    settled: () =>
      consumer.observe({
        occurrenceId: "occ",
        event: { phase: "run.settled", context: { kind: "operation", scope: scope("run") } },
      } as never),
    kinds: (kind: string) => effects.filter((effect) => effect.kind === kind),
    texts: () => flat(panel()).flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    bars: () => flat(panel()).flatMap((node) => (node.kind === "progress" ? [node] : [])),
    table: () => flat(panel()).flatMap((node) => (node.kind === "table" ? [node] : []))[0],
    buttons: () => flat(panel()).flatMap((node) => (node.kind === "button" ? [node] : [])),
    nextConfig: (next: unknown) => {
      config = next;
      revision++;
    },
  };
}
