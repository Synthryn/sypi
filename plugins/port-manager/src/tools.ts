import type { PluginHostJson } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { clip } from "./nodes.ts";
import { Refusal, selection, startedText, type Listener, type Ports } from "./ports.ts";

export type Fate = "stopped" | "killed" | "still-running" | "gone" | "denied";
export interface Ended {
  readonly signal: "SIGTERM" | "SIGKILL";
  readonly fate: Fate;
}

/** How long a SIGKILL is waited for. */
const KILL_WAIT_MS = 2000;
const POLL_MS = 50;

/** Never the host, this plugin or init: stopping those would end the session, not free a port. */
export function protect(listener: Listener): number {
  const { pid } = listener;
  if (pid === null)
    throw new Refusal(
      `The owner of port ${listener.port} is not visible (another user's process): nothing was stopped.`,
    );
  if (pid <= 1 || pid === process.pid || pid === process.ppid)
    throw new Refusal(
      `${listener.name || "That process"} (pid ${pid}) is not stopped by this plugin.`,
    );
  return pid;
}

/** SIGTERM, then (with `escalateToKill`) SIGKILL once the grace time passed; `force` sends SIGKILL at once. */
export async function terminate(
  ports: Ports,
  pid: number,
  config: Configuration,
  force: boolean,
): Promise<Ended> {
  const { sys } = ports;
  const first = force ? "SIGKILL" : "SIGTERM";
  const sent = sys.signal(pid, first);
  if (sent === "gone") return { signal: first, fate: "gone" };
  if (sent === "denied") return { signal: first, fate: "denied" };
  const dead = async (ms: number) => {
    const end = sys.now() + ms;
    while (sys.signal(pid, 0) !== "gone") {
      if (sys.now() >= end) return false;
      await sys.sleep(POLL_MS);
    }
    return true;
  };
  if (await dead(force ? KILL_WAIT_MS : config.killGraceSeconds * 1000))
    return { signal: first, fate: force ? "killed" : "stopped" };
  if (force || !config.escalateToKill) return { signal: first, fate: "still-running" };
  sys.signal(pid, "SIGKILL");
  return {
    signal: "SIGKILL",
    fate: (await dead(KILL_WAIT_MS)) ? "killed" : "still-running",
  };
}

const FATE: Record<Fate, string> = {
  stopped: "stopped",
  killed: "killed",
  "still-running": "is still running",
  gone: "was already gone",
  denied: "could not be stopped (not permitted)",
};
export const describeFate = (listener: Listener, ended: Ended) =>
  `${listener.name || "pid"} (pid ${listener.pid}) on port ${listener.port} ${FATE[ended.fate]}${
    ended.fate === "stopped" || ended.fate === "killed" ? ` with ${ended.signal}` : ""
  }.`;

export interface ToolResult {
  [key: string]: PluginHostJson;
  type: string;
  summary: string;
  status: "ok" | "failed" | "refused";
  source: string;
  columns: string[];
  rows: string[][];
  truncated: boolean;
  refused: boolean;
}

export const refused = (type: string, why: string): ToolResult => ({
  type,
  summary: why,
  status: "refused",
  source: "",
  columns: [],
  rows: [],
  truncated: false,
  refused: true,
});

type Given = { [key: string]: PluginHostJson };
function object(input: PluginHostJson, allowed: readonly string[]): Given {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid input");
  for (const key of Object.keys(input))
    if (!allowed.includes(key)) throw new Error("Invalid input");
  return input as Given;
}

const COLUMNS = [
  "port",
  "proto",
  "address",
  "pid",
  "process",
  "user",
  "started",
  "workspace",
  "command",
];

/** `ports.list`: the listening ports as a table, read-only. */
export async function list(
  ports: Ports,
  config: Configuration,
  input: PluginHostJson,
): Promise<ToolResult> {
  const { filter, protocol, workspaceOnly, limit } = object(input, [
    "filter",
    "protocol",
    "workspaceOnly",
    "limit",
  ]);
  if (filter !== undefined && (typeof filter !== "string" || filter.length > 120))
    throw new Error("filter must be text of up to 120 characters");
  if (protocol !== undefined && protocol !== "tcp" && protocol !== "udp")
    throw new Error("protocol must be tcp or udp");
  if (workspaceOnly !== undefined && typeof workspaceOnly !== "boolean")
    throw new Error("workspaceOnly must be true or false");
  if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1))
    throw new Error("limit must be a whole number from 1 to 200");
  const snapshot = await ports.scan(config);
  const found = selection(
    snapshot,
    config,
    typeof filter === "string" ? filter : "",
    workspaceOnly === true,
  ).filter((l) => protocol === undefined || l.proto === protocol);
  const shown = found.slice(
    0,
    Math.min(typeof limit === "number" ? limit : config.toolRows, config.toolRows),
  );
  const own = found.filter((l) => l.workspace).length;
  return {
    type: "ports",
    summary: `${found.length} listening port${found.length === 1 ? "" : "s"}, ${own} started from this workspace.`,
    status: "ok",
    source: snapshot.source,
    columns: COLUMNS,
    rows: shown.map((l) => [
      String(l.port),
      l.proto,
      clip(l.addresses.join(", "), 120),
      l.pid === null ? "" : String(l.pid),
      clip(l.name, 120),
      clip(l.user, 120),
      startedText(l.started, ports.sys.now(), "time"),
      l.workspace ? "yes" : "no",
      clip(l.args, 200),
    ]),
    truncated: found.length > shown.length,
    refused: false,
  };
}

/** `ports.free`: stop whatever listens on a port and say whether the port is free now. */
export async function free(
  ports: Ports,
  config: Configuration,
  input: PluginHostJson,
): Promise<ToolResult> {
  const { port, protocol, force } = object(input, ["port", "protocol", "force"]);
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("port must be a whole number from 1 to 65535");
  if (protocol !== undefined && protocol !== "tcp" && protocol !== "udp")
    throw new Error("protocol must be tcp or udp");
  if (force !== undefined && typeof force !== "boolean")
    throw new Error("force must be true or false");
  const holds = (l: Listener) =>
    l.port === port && (protocol === undefined || l.proto === protocol);
  const before = await ports.scan(config);
  const targets = before.listeners.filter(holds);
  if (targets.length === 0) throw new Refusal(`Nothing is listening on port ${port}.`);
  const pids = [...new Set(targets.map(protect))];
  const ended = await Promise.all(
    pids.map((pid) => {
      const target = targets.find((l) => l.pid === pid) as Listener;
      return terminate(ports, pid, config, force === true).then((result) => ({ target, result }));
    }),
  );
  const after = await ports.scan(config).catch(() => undefined);
  const stillUsed = after?.listeners.filter(holds) ?? [];
  const clean = ended.every(
    ({ result }) => result.fate === "stopped" || result.fate === "killed" || result.fate === "gone",
  );
  const lines = ended.map(({ target, result }) => describeFate(target, result)).join(" ");
  const summary =
    clean && stillUsed.length === 0
      ? `Port ${port} is free. ${lines}`
      : `Port ${port} is still in use. ${lines}`;
  return {
    type: "ports.free",
    summary: clip(summary, 500),
    status: clean && stillUsed.length === 0 ? "ok" : "failed",
    source: before.source,
    columns: ["pid", "process", "signal", "result"],
    rows: ended.map(({ target, result }) => [
      String(target.pid),
      clip(target.name, 120),
      result.signal,
      result.fate,
    ]),
    truncated: false,
    refused: false,
  };
}
