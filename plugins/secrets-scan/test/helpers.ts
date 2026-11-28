import { execFileSync } from "node:child_process";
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

/** A throwaway workspace holding the files; `tracked` are put in a git index. */
export function project(files: Record<string, string>, tracked: readonly string[] = []): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-secrets-")));
  boxes.push(root);
  write(root, files);
  if (tracked.length > 0) {
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", "--", ...tracked], { cwd: root });
  }
  return root;
}

const GIT = ["-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "commit.gpgsign=false"];
export const git = (root: string, ...args: string[]) =>
  execFileSync("git", [...GIT, ...args], {
    cwd: root,
    stdio: ["ignore", "pipe", "ignore"],
  }).toString();
/** Commits everything in the workspace as one commit; returns its short hash. */
export function commit(root: string, message: string): string {
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", message);
  return git(root, "rev-parse", "--short=8", "HEAD").trim();
}

export const read = (root: string, path: string) => readFileSync(join(root, path), "utf8");

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "secrets-scan" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

export interface Spec {
  kind: string;
  [key: string]: unknown;
}
export interface Options {
  /** What the host answers to `workspace.write`: it applies the change like the real one, or refuses. */
  deny?: string;
}

/** What the host does for a write: check the digest, replace the one place or the whole file. */
function applied(spec: Spec) {
  const path = String(spec["path"]);
  mkdirSync(dirname(path), { recursive: true }); // the host creates missing parent folders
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

/** A consumer over a fake host: settings come from `config`; views and effects are collected; writes land on disk. */
export function app(root: string, config: unknown = null, options: Options = {}) {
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
          return options.deny === undefined
            ? { status: "completed", value: applied(last) }
            : { status: "denied", reason: options.deny };
        default:
          return { status: "completed", value: { revision: "v2" } };
      }
    }
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const consumer = new Consumer(instance, request, { registrationId: "p", revision: "v1" }, root);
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
  const call = (input: unknown) =>
    consumer.invoke("occ", scope("run"), "secrets.scan", input as never) as Promise<{
      summary: string;
      count: number;
      columns: string[];
      rows: string[][];
      truncated: boolean;
    }>;
  const settle = () =>
    consumer.settle("occ", {
      phase: "run.before_settle",
      scope: scope("run"),
      cause: { kind: "provider-complete", requestId: "r" },
      continuationId: "c",
      depth: 0,
      ordinal: 0,
    } as never);
  return {
    effects,
    panel,
    scan: (input: unknown = {}) => call(input),
    settle,
    command: (text?: string) => consumer.command("occ", scope(), text),
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    type: (text: string, nodeId = "filter") => action(nodeId, { kind: "input", text }),
    pick: (nodeId: string, optionId: string) => action(nodeId, { kind: "choice", optionId }),
    writes: () => effects.filter((effect) => effect.kind === "workspace.write"),
    texts: () => flat(panel()).flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    tables: () => flat(panel()).flatMap((node) => (node.kind === "table" ? [node] : [])),
    buttons: () => flat(panel()).flatMap((node) => (node.kind === "button" ? [node] : [])),
    /** Everything the plugin published or wrote, as one string, to look for leaks in. */
    everything: () =>
      JSON.stringify([published, effects.filter((e) => e.kind !== "workspace.write")]),
    nextConfig: (next: unknown) => {
      config = next;
      revision++;
    },
  };
}
