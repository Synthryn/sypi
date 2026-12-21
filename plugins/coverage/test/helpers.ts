import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isPublicClientNode } from "@synthryn/sypi/sdk/protocol";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { Consumer } from "../src/consumer.ts";
import { Host, type Request } from "../src/host.ts";
import { Jobs, type JobReport } from "../src/jobs.ts";
import type { Node } from "../src/nodes.ts";
import { Publisher } from "../src/publish.ts";
import { Coverage } from "../src/report.ts";
import type { Result } from "../src/result.ts";

export const NOW = Date.parse("2026-11-28T12:00:00Z");
const FIXTURES = join(import.meta.dirname, "fixtures");
export const fixture = (name: string): string => readFileSync(join(FIXTURES, name), "utf8");

/** The first of a list a test knows is not empty. */
export function first<T>(list: readonly T[]): T {
  const found = list[0];
  if (found === undefined) throw new Error("expected a first item");
  return found;
}

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

export interface Box {
  readonly root: string;
  write(path: string, text: string): void;
  git(...args: string[]): string;
}

/** A throwaway workspace holding the fixture sources and `reports` (workspace path to fixture name). */
export function project(
  reports: Record<string, string> = { "coverage/lcov.info": "lcov.info" },
): Box {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-cov-")));
  boxes.push(root);
  cpSync(join(FIXTURES, "src"), join(root, "src"), { recursive: true });
  const box: Box = {
    root,
    write(path, text) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    },
    git(...args) {
      const run = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        cwd: root,
        encoding: "utf8",
      });
      if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
      return run.stdout;
    },
  };
  for (const [path, name] of Object.entries(reports)) box.write(path, fixture(name));
  return box;
}

/** A repository on `main` holding the fixture sources, with `calc.ts` then changed on a branch. */
export function repository(box: Box, change: (box: Box) => void = () => undefined) {
  box.git("init", "-q", "-b", "main");
  box.write(".gitignore", "coverage/\nbin/\n");
  box.git("add", ".");
  box.git("commit", "-q", "-m", "base");
  box.git("checkout", "-q", "-b", "feature");
  change(box);
}

/** A program the coverage command can be: writes the lcov report and prints a line. */
export function fakeCommand(box: Box, name = "make-coverage", seconds = 0): string {
  const path = join(box.root, "bin", name);
  box.write(
    `bin/${name}`,
    `#!/bin/sh\nmkdir -p coverage\ncat > coverage/lcov.info <<'EOT'\n${fixture("lcov.info")}EOT\necho "wrote coverage"\n${seconds > 0 ? `sleep ${seconds}\n` : ""}`,
  );
  chmodSync(path, 0o755);
  return path;
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "coverage" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

type View = {
  scope: { viewId: string };
  root: Node & { children: Node[] };
  fallback: { text: string };
};

/** A consumer over a fake host: settings come from `config`; every published tree is checked against the host's own node schema. */
export function app(
  box: Box,
  config: Record<string, unknown> = {},
  options: { refuseJobs?: boolean; drawn?: boolean } = {},
) {
  let current: Record<string, unknown> = { path: [], ...config };
  let revision = 0;
  const panels: { children: Node[]; fallback: string }[] = [];
  const effects: { kind: string; [key: string]: unknown }[] = [];
  let admitted = "";
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: current };
    if (method === "host.effect.admit") {
      const effect = params["effect"] as { kind: string; delivery?: { view: View } };
      effects.push(effect);
      admitted = effect.kind;
      const view = effect.delivery?.view;
      if (view && !isPublicClientNode(view.root))
        throw new Error(`The host would refuse this tree: ${JSON.stringify(view.root)}`);
      if (view) panels.push({ children: view.root.children, fallback: view.fallback.text });
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute")
      return admitted === "job.register" && options.refuseJobs
        ? { status: "refused", reason: "not-authorized" }
        : { status: "completed", value: { revision: "v2" } };
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const drawn = options.drawn ?? true;
  const jobs = new Jobs(20);
  const reports: JobReport[] = [];
  jobs.notify = (report) => void reports.push(report);
  const host = new Host(instance, request);
  const consumer = new Consumer(
    host,
    new Coverage(box.root),
    jobs,
    new Publisher(
      host,
      { panel: { registrationId: "r", revision: "v1" } },
      { badges: drawn, table: drawn, code: drawn, progress: drawn },
    ),
    () => NOW,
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
  const of = <K extends Node["kind"]>(kind: K) =>
    flat(latest()).filter((node): node is Extract<Node, { kind: K }> => node.kind === kind);
  return {
    consumer,
    jobs,
    reports,
    effects,
    panels,
    latest,
    call: (tool: string, input: unknown = {}) =>
      consumer.invoke("occ", scope(), tool, input as never) as unknown as Promise<Result>,
    command: (text = "") => consumer.command("occ", scope("panel"), text),
    press: (nodeId: string) =>
      consumer.action({
        occurrenceId: "occ",
        scope: scope("panel"),
        nodeId,
        value: { kind: "press" },
      } as PluginHostMethodMap["plugin.view.action"]["params"]),
    texts: () => of("text").map((node) => node.text),
    buttons: () => of("button").map((node) => node.nodeId),
    tableRows: (id = "files") => of("table").find((node) => node.nodeId === id)?.rows ?? [],
    code: () => of("code").map((node) => node.text),
    bars: () => of("progress").map((node) => `${node.label}|${node.value}/${node.max}`),
    badges: () => of("badges").flatMap((node) => node.items.map((item) => item.label)),
    setConfig: (next: Record<string, unknown>) => {
      current = { path: [], ...next };
      revision++;
    },
  };
}

/** Polls until the condition holds. */
export async function until(condition: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await sleep(20);
  }
}
