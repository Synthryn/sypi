export const KINDS = ["pods", "deployments", "services", "events", "nodes", "namespaces"] as const;
export type Kind = (typeof KINDS)[number];
/** Kinds that live outside any namespace. */
export const CLUSTER_WIDE: readonly Kind[] = ["nodes", "namespaces"];
type Json = Record<string, unknown>;
const obj = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown): number => (typeof value === "number" ? value : 0);

/** kubectl's compact age: `45s`, `7m`, `3h`, `12d`. */
export function ago(since: string, now: number): string {
  const ms = now - Date.parse(since);
  if (!Number.isFinite(ms)) return "";
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 120) return `${seconds}s`;
  if (seconds < 7200) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 172800) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

export interface Table {
  readonly columns: string[];
  readonly rows: string[][];
}
type Row = (item: Json, age: (since: string) => string) => string[];

function podStatus(item: Json): string {
  const meta = obj(item["metadata"]);
  if (str(meta["deletionTimestamp"]) !== "") return "Terminating";
  const status = obj(item["status"]);
  for (const container of list(status["containerStatuses"])) {
    const state = obj(obj(container)["state"]);
    const waiting = str(obj(state["waiting"])["reason"]);
    if (waiting !== "") return waiting;
    const ended = obj(state["terminated"]);
    if (num(ended["exitCode"]) !== 0 && str(ended["reason"]) !== "") return str(ended["reason"]);
  }
  return str(status["reason"]) || str(status["phase"]);
}

const ports = (spec: Json): string =>
  list(spec["ports"])
    .map((entry) => {
      const port = obj(entry);
      return `${num(port["port"])}${port["nodePort"] ? `:${num(port["nodePort"])}` : ""}/${str(port["protocol"])}`;
    })
    .join(",");

const ready = (item: Json): string => {
  const containers = list(obj(item["status"])["containerStatuses"]);
  const total = list(obj(item["spec"])["containers"]).length;
  return `${containers.filter((entry) => obj(entry)["ready"] === true).length}/${total}`;
};

const DEFINITIONS: Record<Kind, { columns: string[]; row: Row }> = {
  pods: {
    columns: ["Name", "Ready", "Status", "Restarts", "Age", "Node"],
    row: (item, age) => [
      str(obj(item["metadata"])["name"]),
      ready(item),
      podStatus(item),
      String(
        list(obj(item["status"])["containerStatuses"]).reduce<number>(
          (sum, entry) => sum + num(obj(entry)["restartCount"]),
          0,
        ),
      ),
      age(str(obj(item["metadata"])["creationTimestamp"])),
      str(obj(item["spec"])["nodeName"]),
    ],
  },
  deployments: {
    columns: ["Name", "Ready", "Up-to-date", "Available", "Age"],
    row: (item, age) => {
      const status = obj(item["status"]);
      return [
        str(obj(item["metadata"])["name"]),
        `${num(status["readyReplicas"])}/${num(obj(item["spec"])["replicas"])}`,
        String(num(status["updatedReplicas"])),
        String(num(status["availableReplicas"])),
        age(str(obj(item["metadata"])["creationTimestamp"])),
      ];
    },
  },
  services: {
    columns: ["Name", "Type", "Cluster-IP", "External-IP", "Ports", "Age"],
    row: (item, age) => {
      const spec = obj(item["spec"]);
      const balancer = list(obj(obj(item["status"])["loadBalancer"])["ingress"]).map((entry) =>
        str(obj(entry)["ip"] || obj(entry)["hostname"]),
      );
      return [
        str(obj(item["metadata"])["name"]),
        str(spec["type"]),
        str(spec["clusterIP"]),
        [...list(spec["externalIPs"]).map(String), ...balancer].join(",") || "<none>",
        ports(spec),
        age(str(obj(item["metadata"])["creationTimestamp"])),
      ];
    },
  },
  events: {
    columns: ["Last seen", "Type", "Reason", "Object", "Message"],
    row: (item, age) => {
      const about = obj(item["involvedObject"]);
      return [
        age(
          str(item["lastTimestamp"]) ||
            str(item["eventTime"]) ||
            str(obj(item["metadata"])["creationTimestamp"]),
        ),
        str(item["type"]),
        str(item["reason"]),
        `${str(about["kind"]).toLowerCase()}/${str(about["name"])}`,
        str(item["message"]),
      ];
    },
  },
  nodes: {
    columns: ["Name", "Status", "Roles", "Version", "Age"],
    row: (item, age) => {
      const meta = obj(item["metadata"]);
      const condition = list(obj(item["status"])["conditions"])
        .map(obj)
        .find((entry) => entry["type"] === "Ready");
      const roles = Object.keys(obj(meta["labels"]))
        .filter((label) => label.startsWith("node-role.kubernetes.io/"))
        .map((label) => label.slice("node-role.kubernetes.io/".length));
      return [
        str(meta["name"]),
        condition?.["status"] === "True" ? "Ready" : "NotReady",
        roles.join(",") || "<none>",
        str(obj(obj(item["status"])["nodeInfo"])["kubeletVersion"]),
        age(str(meta["creationTimestamp"])),
      ];
    },
  },
  namespaces: {
    columns: ["Name", "Status", "Age"],
    row: (item, age) => [
      str(obj(item["metadata"])["name"]),
      str(obj(item["status"])["phase"]),
      age(str(obj(item["metadata"])["creationTimestamp"])),
    ],
  },
};

/** The objects of `kubectl get -o json` (a List, or one object) as rows; `all` adds a Namespace column. */
export function table(kind: Kind, json: unknown, now: number, all: boolean): Table {
  const root = obj(json);
  const items = Array.isArray(root["items"]) ? root["items"].map(obj) : [root];
  const when = (item: Json) =>
    Date.parse(
      str(item["lastTimestamp"]) ||
        str(item["eventTime"]) ||
        str(obj(item["metadata"])["creationTimestamp"]),
    ) || 0;
  const sorted = kind === "events" ? items.toSorted((a, b) => when(b) - when(a)) : items;
  const definition = DEFINITIONS[kind];
  const age = (since: string) => ago(since, now);
  const rows = sorted.map((item) => {
    const row = definition.row(item, age);
    return all ? [str(obj(item["metadata"])["namespace"]), ...row] : row;
  });
  return { columns: all ? ["Namespace", ...definition.columns] : definition.columns, rows };
}

/** `kubectl top` without headers: each line's whitespace-separated columns. */
export function top(output: string, nodes: boolean, all: boolean): Table {
  const rows = output
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => line.trim().split(/\s+/u));
  const columns = nodes
    ? ["Name", "CPU", "CPU%", "Memory", "Memory%"]
    : all
      ? ["Namespace", "Name", "CPU", "Memory"]
      : ["Name", "CPU", "Memory"];
  return { columns, rows: rows.map((row) => columns.map((_, at) => row[at] ?? "")) };
}
