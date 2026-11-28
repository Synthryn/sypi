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
import { configuration, type Configuration } from "../src/config.ts";
import { Consumer, type Request } from "../src/consumer.ts";
import type { Node } from "../src/panel.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

/** A throwaway workspace holding the files. */
export function project(files: Record<string, string | Buffer>): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-grep-")));
  boxes.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

export const read = (root: string, path: string) => readFileSync(join(root, path), "utf8");
export const settings = (given: Record<string, unknown> = {}): Configuration =>
  configuration({ engine: "builtin", ...given });

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "search-replace" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

export interface Spec {
  kind: string;
  [key: string]: unknown;
}
export interface Options {
  /** What the host answers to `workspace.write` for a path ending with this text: a refusal. */
  deny?: string;
  diff?: boolean;
}

/** What the host does for a write: check the digest, replace the one place. */
function applied(spec: Spec) {
  const path = String(spec["path"]);
  const before = existsSync(path) ? readFileSync(path, "utf8") : null;
  const digest = before === null ? null : createHash("sha256").update(before).digest("hex");
  if (digest !== spec["expectedDigest"]) throw new Error("file-changed");
  const oldText = spec["oldText"] as string | undefined;
  if (oldText !== undefined) {
    if (before === null || before.indexOf(oldText) !== before.lastIndexOf(oldText))
      throw new Error("patch-does-not-match-once");
    writeFileSync(
      path,
      before.replace(oldText, () => String(spec["newText"])),
    );
  } else writeFileSync(path, String(spec["newText"]));
  return { status: "written" };
}

/** A consumer over a fake host: settings come from `config`; views and effects are collected. */
export function app(root: string, config: unknown = { engine: "builtin" }, options: Options = {}) {
  const published: Node[] = [];
  const effects: Spec[] = [];
  let revision = 0;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: config };
    if (method === "host.effect.admit") {
      const effect = params["effect"] as Spec & { delivery?: { view: { root: Node } } };
      effects.push(effect);
      if (effect.delivery) published.push(effect.delivery.view.root);
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute") {
      const last = effects.at(-1) as Spec;
      switch (last.kind) {
        case "workspace.open":
          return { status: "completed", value: { status: "requested" } };
        case "workspace.write":
          return options.deny !== undefined && String(last["path"]).endsWith(options.deny)
            ? { status: "denied", reason: "denied" }
            : { status: "completed", value: applied(last) };
        default:
          return { status: "completed", value: { revision: "v2" } };
      }
    }
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const consumer = new Consumer(instance, request, { registrationId: "p", revision: "v1" }, root, {
    diff: options.diff ?? true,
  });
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
  const panel = () => {
    const node = published.at(-1);
    return node?.kind === "group" ? node.children : [];
  };
  const action = (nodeId: string, value: unknown) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope(),
      nodeId,
      value,
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  const kinds = <K extends Node["kind"]>(kind: K) =>
    flat(panel()).filter((node): node is Extract<Node, { kind: K }> => node.kind === kind);
  return {
    effects,
    panel,
    command: (text?: string) => consumer.command("occ", scope(), text),
    tool: (input: unknown) =>
      consumer.invoke("occ", scope("run"), "search.text", input as never) as Promise<{
        summary: string;
        count: number;
        columns: string[];
        rows: string[][];
        truncated: boolean;
      }>,
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    type: (nodeId: string, text: string) => action(nodeId, { kind: "input", text }),
    pick: (nodeId: string, optionId: string) => action(nodeId, { kind: "choice", optionId }),
    writes: () => effects.filter((effect) => effect.kind === "workspace.write"),
    opens: () => effects.filter((effect) => effect.kind === "workspace.open"),
    texts: () => kinds("text").map((node) => node.text),
    tables: () => kinds("table"),
    buttons: () => kinds("button"),
    diffs: () => kinds("diff"),
    groups: () => kinds("group"),
    frame: () => JSON.stringify(published.at(-1)),
    nextConfig: (next: unknown) => {
      config = next;
      revision++;
    },
  };
}
