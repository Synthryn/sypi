import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { dirname, join } from "node:path";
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

const PS = [
  '{"ID":"aaaaaaaaaaaa1111","Names":"web","Image":"nginx:1.27","State":"running","Status":"Up 2 hours (healthy)","Ports":"0.0.0.0:8080->80/tcp","Labels":"com.docker.compose.service=web,x=y"}',
  '{"ID":"bbbbbbbbbbbb2222","Names":"db","Image":"postgres:16","State":"running","Status":"Up 2 hours (unhealthy)","Ports":"5432/tcp"}',
  '{"ID":"cccccccccccc3333","Names":"old","Image":"busybox","State":"exited","Status":"Exited (0) 3 days ago","Ports":""}',
];
const INSPECT = JSON.stringify([
  {
    Name: "/web",
    Created: "2026-11-01T10:00:00Z",
    State: { Status: "running", ExitCode: 0, Health: { Status: "healthy" } },
    Config: {
      Image: "nginx:1.27",
      Cmd: ["nginx", "-g", "daemon off;"],
      Env: ["API_KEY=hunter2", "MODE=prod"],
    },
    HostConfig: { RestartPolicy: { Name: "always" } },
    NetworkSettings: {
      Ports: { "80/tcp": [{ HostIp: "0.0.0.0", HostPort: "8080" }] },
      Networks: { bridge: {} },
    },
    Mounts: [{ Source: "/srv/www", Destination: "/usr/share/nginx/html" }],
  },
]);

/** A stand-in for docker: records every call's arguments (`|` after each) and prints fixtures. */
const script = (log: string) => `#!/bin/sh
{ for a in "$@"; do printf '%s|' "$a"; done; echo; } >> '${log}'
if [ "$1" = "--context" ]; then shift 2; fi
case "$1" in
  ps) if [ "$2" = "-a" ]; then cat <<'END'
${PS.join("\n")}
END
      else cat <<'END'
${PS.slice(0, 2).join("\n")}
END
      fi ;;
  images) echo '{"Repository":"nginx","Tag":"1.27","ID":"sha256abc","Size":"187MB","CreatedSince":"2 weeks ago"}' ;;
  volume) echo '{"Name":"pgdata","Driver":"local","Scope":"local","Mountpoint":"/var/lib/docker/volumes/pgdata"}' ;;
  network) echo '{"Name":"bridge","ID":"net123456789012","Driver":"bridge","Scope":"local"}' ;;
  container) cat <<'END'
${INSPECT}
END
    ;;
  logs) echo "line one"; echo "line two" >&2
    for a in "$@"; do if [ "$a" = "-f" ]; then sleep 30; fi; done ;;
  stats) echo '{"Name":"web","CPUPerc":"0.50%","MemUsage":"12MiB / 1GiB","MemPerc":"1.17%","NetIO":"1kB / 2kB","BlockIO":"0B / 0B","PIDs":"5"}' ;;
  start|stop|restart|rm) for a in "$@"; do if [ "$a" = "bad" ]; then echo "Error: no such container: bad" >&2; exit 1; fi; done; echo ok ;;
  exec) echo "exec output" ;;
  build) echo "built image" ;;
  compose) while [ $# -gt 0 ] && [ "$1" != "ps" ] && [ "$1" != "up" ] && [ "$1" != "down" ] && [ "$1" != "restart" ] && [ "$1" != "build" ] && [ "$1" != "logs" ]; do shift; done
    case "$1" in
      ps) echo '{"Service":"web","Name":"shop-web-1","State":"running","Status":"Up 1 hour","Publishers":[{"URL":"0.0.0.0","TargetPort":80,"PublishedPort":8080,"Protocol":"tcp"}]}' ;;
      logs) echo "web-1  | served" ;;
      *) echo "compose $1 done" ;;
    esac ;;
  *) echo "unknown $1" >&2; exit 2 ;;
esac
`;

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

export interface Box {
  readonly root: string;
  readonly bin: string;
  /** Every call the fake docker received, one line each (`|` after each argument). */
  calls(): string[];
  /** The calls other than the plugin's own look at the state (`ps -a`). */
  changes(): string[];
}

/** A throwaway workspace with a fake `docker` in its bin folder; `calls()` reads what the plugin ran. */
export function project(
  files: Record<string, string> = { "compose.yaml": "services:\n  web:\n    image: nginx\n" },
): Box {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-containers-")));
  boxes.push(root);
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const log = join(root, "calls.log");
  writeFileSync(log, "");
  writeFileSync(join(bin, "docker"), script(log));
  chmodSync(join(bin, "docker"), 0o755);
  for (const [path, text] of Object.entries({ "app/Dockerfile": "FROM busybox\n", ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const lines = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
  return {
    root,
    bin,
    calls: lines,
    changes: () => lines().filter((line) => !line.startsWith("ps|")),
  };
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "containers" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

export interface Shown {
  children: Node[];
  fallback: string;
}
type View = {
  scope: { viewId: string };
  root: Node & { children: Node[] };
  fallback: { text: string };
};

/** A consumer over a fake host: settings come from `config` (plus the fake docker's folder as `path`). */
export function app(
  box: Box,
  config: Record<string, unknown> = {},
  options: { refuseJobs?: boolean; drawn?: boolean } = {},
) {
  let current: Record<string, unknown> = { path: [box.bin], ...config };
  let revision = 0;
  const panels: Shown[] = [];
  const statuses: { text: string; kind: string }[] = [];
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
      if (view?.scope.viewId === "containers")
        panels.push({ children: view.root.children, fallback: view.fallback.text });
      if (view?.scope.viewId === "containers-status")
        statuses.push({
          text:
            view.root.kind === "badges"
              ? (view.root.items[0]?.label ?? "")
              : view.root.kind === "text"
                ? view.root.text
                : "",
          kind: view.root.kind,
        });
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute")
      return admitted === "job.register" && options.refuseJobs
        ? { status: "refused", reason: "not-authorized" }
        : { status: "completed", value: { revision: "v2" } };
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const registration = { registrationId: "r", revision: "v1" };
  const drawn = options.drawn ?? true;
  const follows = new Follows(20);
  const reports: JobReport[] = [];
  follows.notify = (report) => void reports.push(report);
  let now = 1_000_000;
  const host = new Host(instance, request);
  const consumer = new Consumer(
    host,
    new Engine(box.root),
    follows,
    new Publisher(
      host,
      { panel: registration, status: registration },
      { badges: drawn, table: drawn, code: drawn },
    ),
    () => now,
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
    statuses,
    latest,
    call: (tool: string, input: unknown = {}, signal?: AbortSignal) =>
      consumer.invoke(
        "occ",
        scope(),
        tool,
        input as never,
        60000,
        signal,
      ) as unknown as Promise<Result>,
    command: (text = "") => consumer.command("occ", scope("panel"), text),
    press: (nodeId: string) =>
      consumer.action({
        occurrenceId: "occ",
        scope: scope("panel"),
        nodeId,
        value: { kind: "press" },
      } as PluginHostMethodMap["plugin.view.action"]["params"]),
    hook: () =>
      consumer.hook("occ", {
        phase: "model.before_request",
        requestId: "r",
        instructions: [],
        scope: scope(),
      } as never),
    texts: () => flat(latest()).flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    buttons: () => flat(latest()).flatMap((node) => (node.kind === "button" ? [node.nodeId] : [])),
    kinds: () => flat(latest()).map((node) => node.kind),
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
    advance: (ms: number) => void (now += ms),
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
