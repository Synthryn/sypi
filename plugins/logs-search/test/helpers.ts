import {
  chmodSync,
  utimesSync,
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
import { Engine } from "../src/engine.ts";
import { Follows, type JobReport } from "../src/follow.ts";
import { Host, type Request } from "../src/host.ts";
import type { Node } from "../src/nodes.ts";
import { Publisher } from "../src/publish.ts";
import type { Result } from "../src/result.ts";

/** The moment the tests live at; the fixture logs are written relative to it. */
export const NOW = Date.parse("2026-11-28T12:00:00Z");

export const APP_LOG = [
  "2026-11-28T10:00:00Z INFO server started on port 8080",
  "2026-11-28T10:00:05Z ERROR db connection refused 10.0.0.5:5432 (attempt 1)",
  "2026-11-28T10:00:10Z ERROR db connection refused 10.0.0.5:5432 (attempt 2)",
  "    at connect (db.js:42)",
  "2026-11-28T10:00:15Z WARN slow request id=7f3a9c10-1b2c-4d5e-8f90-a1b2c3d4e5f6 took 2300ms",
  "2026-11-28T10:30:00Z ERROR db connection refused 10.0.0.6:5432 (attempt 9)",
  '2026-11-28T11:00:00Z ERROR login failed password=hunter2 for user "bob"',
  "2026-11-28T11:50:00Z FATAL out of memory",
  "",
].join("\n");

/** A stand-in for journalctl, docker and log: records each call's arguments and prints fixtures. */
const FAKE = (log: string) => `#!/bin/sh
{ printf '%s|' "$(basename "$0")"; for a in "$@"; do printf '%s|' "$a"; done; echo; } >> '${log}'
case "$(basename "$0")" in
  journalctl) echo "2026-11-28T11:00:00+0000 host nginx[1]: connect() failed (111: Connection refused) ERROR"
              echo "2026-11-28T11:05:00+0000 host nginx[1]: worker started INFO" ;;
  docker) case "$1" in
            logs) for a in "$@"; do if [ "$a" = "-f" ]; then echo "tail started ERROR boom 1"; sleep 30; exit 0; fi; done
                  echo "2026-11-28T11:00:00.000000000Z ERROR container crashed code 137"
                  echo "2026-11-28T11:00:01.000000000Z INFO restarting" ;;
          esac ;;
  log) echo "2026-11-28 11:00:00.123 E  kernel[0:1] disk full"
       echo "2026-11-28 11:00:01.123 Df launchd[1:2] started job" ;;
esac
`;

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

export interface Box {
  readonly root: string;
  readonly bin: string;
  /** The calls the fake programs received, one line each. */
  calls(): string[];
}

/** A throwaway workspace with fixture logs and fake programs in its bin folder. */
export function project(files: Record<string, string> = {}): Box {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-logs-")));
  boxes.push(root);
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const log = join(root, "calls.log");
  writeFileSync(log, "");
  for (const name of ["journalctl", "docker", "log"]) {
    writeFileSync(join(bin, name), FAKE(log));
    chmodSync(join(bin, name), 0o755);
  }
  for (const [path, text] of Object.entries({ "logs/app.log": APP_LOG, ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
    utimesSync(join(root, path), NOW / 1000, NOW / 1000);
  }
  return { root, bin, calls: () => readFileSync(log, "utf8").split("\n").filter(Boolean) };
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "logs-search" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

type View = {
  scope: { viewId: string };
  root: Node & { children: Node[] };
  fallback: { text: string };
};

/** A consumer over a fake host: settings come from `config` (plus the fake programs' folder as `path`). */
export function app(
  box: Box,
  config: Record<string, unknown> = {},
  options: { refuseJobs?: boolean; drawn?: boolean } = {},
) {
  let current: Record<string, unknown> = { path: [box.bin], ...config };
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
  const follows = new Follows(20);
  const reports: JobReport[] = [];
  follows.notify = (report) => void reports.push(report);
  const host = new Host(instance, request);
  const consumer = new Consumer(
    host,
    new Engine(box.root, () => NOW),
    follows,
    new Publisher(
      host,
      { panel: { registrationId: "r", revision: "v1" } },
      { badges: drawn, table: drawn, code: drawn },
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
  const latest = () => panels.at(-1)?.children ?? [];
  return {
    consumer,
    follows,
    reports,
    effects,
    panels,
    latest,
    call: (tool: string, input: unknown = {}) =>
      consumer.invoke("occ", scope(), tool, input as never, 60000) as unknown as Promise<Result>,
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
    tableRows: () => flat(latest()).flatMap((node) => (node.kind === "table" ? node.rows : [])),
    code: () => flat(latest()).flatMap((node) => (node.kind === "code" ? [node.text] : [])),
    badges: () =>
      flat(latest()).flatMap((node) =>
        node.kind === "badges" ? node.items.map((i) => i.label) : [],
      ),
    setConfig: (next: Record<string, unknown>) => {
      current = { path: [box.bin], ...next };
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
