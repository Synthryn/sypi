import { type PluginHostJson, clip, plural } from "@synthryn/sypi/sdk/host";
import { argumentsOf, take } from "./args.ts";
import { composeFile, inside, Refusal, type Outcome } from "./cli.ts";
import type { Configuration } from "./config.ts";
import { containerFacts, masked, scalarFacts, type Doc } from "./inspect.ts";
import { container, pick, records, text as field } from "./parse.ts";
import { printed, table, type Result } from "./result.ts";

/** One client invocation a tool call (or a panel button) comes to, checked before anything runs. */
export interface Plan {
  /** The arguments after the program and the engine selection. */
  readonly args: string[];
  /** Whether it changes containers, images or volumes: those ask every time. */
  readonly change: boolean;
  /** Whether stderr belongs to the same stream as stdout (logs, exec and compose write to both). */
  readonly merge: boolean;
  /** A followed log: runs as a host job until it ends or is stopped. */
  readonly follow: boolean;
  /** The command's output as a result. It runs only after a successful exit. */
  readonly shape: (outcome: Outcome, command: string) => Result;
}
export interface Ctx {
  readonly config: Configuration;
  readonly workspace: string;
}
type Planner = (input: PluginHostJson, ctx: Ctx) => Plan;

const KINDS = ["containers", "images", "volumes", "networks", "compose"] as const;
export type Kind = (typeof KINDS)[number];

const plan = (args: string[], shape: Plan["shape"], over: Partial<Plan> = {}): Plan => ({
  args,
  change: false,
  merge: false,
  follow: false,
  shape,
  ...over,
});

const size = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (typeof value !== "number") return "";
  const units = ["B", "kB", "MB", "GB", "TB"];
  let n = value;
  let at = 0;
  while (n >= 1000 && at < units.length - 1) {
    n /= 1000;
    at++;
  }
  return `${at === 0 ? n : n.toFixed(1)}${units[at]}`;
};

/** Rows for one kind of listing, from the client's JSON. */
function rowsOf(kind: Kind, output: string): { columns: string[]; rows: string[][]; noun: string } {
  const list = records(output);
  if (kind === "containers" || kind === "compose") {
    const items = list.map(container);
    return kind === "compose"
      ? {
          noun: "service container",
          columns: ["service", "name", "state", "status", "ports"],
          rows: items.map((c) => [c.service, c.name, c.state, c.status, c.ports]),
        }
      : {
          noun: "container",
          columns: ["name", "image", "state", "status", "ports"],
          rows: items.map((c) => [c.name, c.image, c.state, c.status, c.ports]),
        };
  }
  if (kind === "images")
    return {
      noun: "image",
      columns: ["image", "id", "size", "created"],
      rows: list.map((r) => {
        const repo = field(r, "Repository");
        const name =
          repo === "" ? field(r, "Names", "RepoTags") : `${repo}:${field(r, "Tag") || "latest"}`;
        return [
          name || "<none>",
          field(r, "ID", "Id")
            .replace(/^sha256:/u, "")
            .slice(0, 12),
          size(pick(r, "Size")),
          field(r, "CreatedSince", "CreatedAt", "Created"),
        ];
      }),
    };
  if (kind === "volumes")
    return {
      noun: "volume",
      columns: ["name", "driver", "scope", "mountpoint"],
      rows: list.map((r) => [
        field(r, "Name"),
        field(r, "Driver"),
        field(r, "Scope"),
        field(r, "Mountpoint"),
      ]),
    };
  return {
    noun: "network",
    columns: ["name", "id", "driver", "scope"],
    rows: list.map((r) => [
      field(r, "Name"),
      field(r, "ID", "Id").slice(0, 12),
      field(r, "Driver"),
      field(r, "Scope"),
    ]),
  };
}

const LIST: Readonly<Record<"images" | "volumes" | "networks", string[]>> = {
  images: ["images", "--format", "{{json .}}"],
  volumes: ["volume", "ls", "--format", "{{json .}}"],
  networks: ["network", "ls", "--format", "{{json .}}"],
};

const list: Planner = (input, { config, workspace }) => {
  const args = argumentsOf(input, ["kind", "all", "filter", "file"]);
  const kind = take.choice(args, "kind", KINDS, "containers");
  const all = args["all"] === undefined ? config.showStopped : take.flag(args, "all");
  const filter = (take.line(args, "filter", 120) ?? "").toLowerCase();
  const base =
    kind === "compose"
      ? [
          "compose",
          "-f",
          composeFile(workspace, config, take.line(args, "file", 200)),
          "ps",
          ...(all ? ["-a"] : []),
          "--format",
          "json",
        ]
      : kind === "containers"
        ? ["ps", ...(all ? ["-a"] : []), "--format", "{{json .}}"]
        : LIST[kind];
  return plan(base, (outcome, command) => {
    const shown = rowsOf(kind, outcome.stdout);
    const rows =
      filter === ""
        ? shown.rows
        : shown.rows.filter((row) => row.join(" ").toLowerCase().includes(filter));
    return table(
      kind,
      shown.noun,
      command,
      shown.columns,
      rows,
      config.listLimit,
      outcome,
      rows.length > 0 ? ` Inspect one with containers.inspect.` : "",
    );
  });
};

const inspect: Planner = (input, { config }) => {
  const args = argumentsOf(input, ["kind", "name"]);
  const kind = take.choice(
    args,
    "kind",
    ["container", "image", "volume", "network"] as const,
    "container",
  );
  const name = take.name(args);
  return plan([kind, "inspect", name], (outcome, command) => {
    const parsed: unknown = JSON.parse(outcome.stdout);
    if (!Array.isArray(parsed))
      throw new Refusal("The runtime answered inspect with something other than a list.");
    const [first]: (Doc | undefined)[] = parsed;
    if (!first) return printed("inspect", `${name}: nothing to show.`, command, "", outcome);
    const facts = kind === "container" ? containerFacts(first, config.showEnv) : scalarFacts(first);
    const document = JSON.stringify(masked(first, config.showEnv), null, 2);
    return {
      ...table("inspect", "fact", command, ["field", "value"], facts, 40, outcome),
      summary: `${kind} ${name}`,
      text: clip(document, config.outputBytes),
      truncated: document.length > config.outputBytes,
    };
  });
};

const logs: Planner = (input, { config }) => {
  const args = argumentsOf(input, ["name", "tail", "since", "timestamps", "follow"]);
  const name = take.name(args);
  const tail = take.whole(args, "tail", 1, 5000) ?? config.logTail;
  const since = take.since(args);
  const follow = take.flag(args, "follow");
  return plan(
    [
      "logs",
      "--tail",
      String(tail),
      ...(since ? ["--since", since] : []),
      ...(take.flag(args, "timestamps") ? ["--timestamps"] : []),
      ...(follow ? ["-f"] : []),
      name,
    ],
    (outcome, command) => {
      const lines =
        outcome.stdout.trimEnd() === "" ? 0 : outcome.stdout.trimEnd().split("\n").length;
      return printed(
        "logs",
        `${plural(lines, "line")} of ${name}${since ? ` since ${since}` : ""}.`,
        command,
        outcome.stdout,
        outcome,
      );
    },
    { merge: true, follow },
  );
};

const stats: Planner = (input, { config }) => {
  const args = argumentsOf(input, ["name"]);
  const name = take.optionalName(args, "name");
  return plan(
    ["stats", "--no-stream", "--format", "{{json .}}", ...(name ? [name] : [])],
    (outcome, command) => {
      const rows = records(outcome.stdout).map((r) => [
        field(r, "Name", "name"),
        field(r, "CPUPerc", "cpu_percent", "CPU"),
        field(r, "MemUsage", "mem_usage"),
        field(r, "MemPerc", "mem_percent"),
        field(r, "NetIO", "net_io"),
        field(r, "BlockIO", "block_io"),
        field(r, "PIDs", "pids"),
      ]);
      return table(
        "stats",
        "running container",
        command,
        ["name", "cpu", "memory", "mem %", "net io", "block io", "pids"],
        rows,
        config.listLimit,
        outcome,
      );
    },
  );
};

const composeLogs: Planner = (input, { config, workspace }) => {
  const args = argumentsOf(input, ["file", "services", "tail", "since"]);
  const file = composeFile(workspace, config, take.line(args, "file", 200));
  const services = take.optionalNames(args, "services");
  const since = take.since(args);
  return plan(
    [
      "compose",
      "-f",
      file,
      "logs",
      "--no-color",
      "--tail",
      String(take.whole(args, "tail", 1, 5000) ?? config.logTail),
      ...(since ? ["--since", since] : []),
      ...services,
    ],
    (outcome, command) =>
      printed(
        "logs",
        `Logs of ${services.length === 0 ? "every service" : services.join(", ")} in ${file}.`,
        command,
        outcome.stdout,
        outcome,
      ),
    { merge: true },
  );
};

const act: Planner = (input) => {
  const args = argumentsOf(input, ["action", "names", "force", "volumes", "timeout"]);
  const action = take.choice(args, "action", ["start", "stop", "restart", "rm"] as const);
  const names = take.names(args);
  const timeout = take.whole(args, "timeout", 0, 600);
  const flags = [
    ...(action === "rm" && take.flag(args, "force") ? ["-f"] : []),
    ...(action === "rm" && take.flag(args, "volumes") ? ["-v"] : []),
    ...((action === "stop" || action === "restart") && timeout !== undefined
      ? ["-t", String(timeout)]
      : []),
  ];
  return plan(
    [action, ...flags, ...names],
    (outcome, command) =>
      printed("action", `${action} ${names.join(", ")}: done.`, command, outcome.stdout, outcome),
    { change: true },
  );
};

const exec: Planner = (input) => {
  const args = argumentsOf(input, ["name", "command", "user", "workdir"]);
  const user = take.line(args, "user", 64);
  const workdir = take.line(args, "workdir", 256);
  const name = take.name(args);
  return plan(
    [
      "exec",
      ...(user ? ["-u", user] : []),
      ...(workdir ? ["-w", workdir] : []),
      name,
      ...take.argv(args, "command"),
    ],
    (outcome, command) => printed("exec", `Ran in ${name}.`, command, outcome.stdout, outcome),
    { change: true, merge: true },
  );
};

const compose: Planner = (input, { config, workspace }) => {
  const args = argumentsOf(input, [
    "action",
    "file",
    "services",
    "build",
    "volumes",
    "removeOrphans",
  ]);
  const action = take.choice(args, "action", ["up", "down", "restart", "build"] as const);
  const file = composeFile(workspace, config, take.line(args, "file", 200));
  const services = take.optionalNames(args, "services");
  const flags =
    action === "up"
      ? ["-d", ...(take.flag(args, "build") ? ["--build"] : [])]
      : action === "down"
        ? [
            ...(take.flag(args, "volumes") ? ["-v"] : []),
            ...(take.flag(args, "removeOrphans") ? ["--remove-orphans"] : []),
          ]
        : [];
  return plan(
    ["compose", "-f", file, action, ...flags, ...(action === "down" ? [] : services)],
    (outcome, command) =>
      printed(
        "compose",
        `compose ${action} finished for ${file}.`,
        command,
        outcome.stdout,
        outcome,
      ),
    { change: true, merge: true },
  );
};

const build: Planner = (input, { workspace }) => {
  const args = argumentsOf(input, ["context", "tag", "file", "noCache"]);
  const context = inside(workspace, take.line(args, "context", 256) ?? ".", "The build context");
  const tag = take.optionalName(args, "tag");
  const file = take.line(args, "file", 256);
  return plan(
    [
      "build",
      ...(tag ? ["-t", tag] : []),
      ...(file ? ["-f", inside(workspace, file, "The Dockerfile")] : []),
      ...(take.flag(args, "noCache") ? ["--no-cache"] : []),
      context,
    ],
    (outcome, command) =>
      printed("build", `Built ${tag ?? context}.`, command, outcome.stdout, outcome),
    { change: true, merge: true },
  );
};

export const PLANNERS: Readonly<Record<string, Planner>> = {
  "containers.list": list,
  "containers.inspect": inspect,
  "containers.logs": logs,
  "containers.stats": stats,
  "containers.compose.logs": composeLogs,
  "containers.act": act,
  "containers.exec": exec,
  "containers.compose": compose,
  "containers.build": build,
};
