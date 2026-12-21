import type { Configuration } from "./config.ts";
import type { Task } from "./discover.ts";
import { textOf, type Job } from "./jobs.ts";
import { durationOf, isFavorite, lastRun, span } from "./tools.ts";
import { clip } from "@synthryn/sypi/sdk/host";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "input"; nodeId: string; label: string; value: string; maxBytes: number }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

/** The interaction kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): ("text" | "button" | "input" | "group")[] {
  const kinds = new Set<Node["kind"]>(["group"]);
  const walk = (list: readonly Node[]) => {
    for (const node of list) {
      kinds.add(node.kind);
      if (node.kind === "group") walk(node.children);
    }
  };
  walk(nodes);
  return [...kinds];
}

/** The tree is limited to 128 nodes; leave room for the fixed ones. */
const NODE_BUDGET = 100;

export interface PanelInput {
  readonly tasks: readonly Task[];
  readonly jobs: readonly Job[];
  /** Services of every session. */
  readonly services: readonly Job[];
  /** The session the panel is for. */
  readonly session: string;
  readonly last: (taskId: string) => Job | undefined;
  readonly config: Configuration;
  readonly filter: string;
  readonly notice: string;
  readonly now: number;
}

function runningNodes(jobs: readonly Job[], now: number, services: boolean): Node[] {
  return jobs.flatMap((job): Node[] => {
    const tail = textOf(job.stdout).trimEnd().split("\n").at(-1) ?? "";
    return [
      {
        kind: "text",
        nodeId: `running:${job.id}`,
        text: `● ${job.name} · ${job.command} · ${span(durationOf(job, now))}${tail === "" ? "" : ` · ${clip(tail, 80)}`}`,
      },
      { kind: "button", nodeId: `stop:${job.id}`, label: `Stop ${job.name}` },
      ...(services
        ? [
            {
              kind: "button" as const,
              nodeId: `serve:${job.id}`,
              label: `Keep ${job.name} running as a service`,
            },
          ]
        : []),
    ];
  });
}

/** Running services of any session: stoppable and restartable, and attachable from another session. */
function serviceNodes(services: readonly Job[], session: string, now: number): Node[] {
  return services.flatMap((job): Node[] => {
    const name = job.service ?? job.id;
    return [
      {
        kind: "text",
        nodeId: `service:${job.id}`,
        text: `● ${name} · ${job.command} · ${span(durationOf(job, now))}${job.session === session ? "" : " · started in another session"}`,
      },
      ...(job.shown.has(session)
        ? []
        : [{ kind: "button" as const, nodeId: `attach:${name}`, label: `Attach to ${name}` }]),
      { kind: "button", nodeId: `restart:${name}`, label: `Restart ${name}` },
      { kind: "button", nodeId: `stop:${job.id}`, label: `Stop ${name}` },
    ];
  });
}

function taskNodes(task: Task, input: PanelInput): Node[] {
  const last = lastRun(input.last(task.id), input.now);
  const facts = [task.name, clip(task.description, 70), last].filter((part) => part !== "");
  return [
    { kind: "text", nodeId: `task:${task.id}`, text: facts.join("  ·  ") },
    { kind: "button", nodeId: `run:${task.id}`, label: `Run ${task.name}` },
  ];
}

/** The end of the latest job's output: stdout, then stderr. */
function outputNodes(job: Job, config: Configuration, now: number): Node[] {
  const lines = textOf(Buffer.concat([job.stdout, job.stderr]))
    .trimEnd()
    .split("\n")
    .slice(-config.tailLines)
    .map((line) => clip(line, 200));
  return [
    {
      kind: "text",
      nodeId: "output-head",
      text: `${job.id} · ${job.command} · ${lastRun(job, now)}`,
    },
    { kind: "text", nodeId: "output", text: lines.join("\n") || "(no output)" },
  ];
}

export function panelChildren(input: PanelInput): Node[] {
  const { tasks, jobs, config, filter, notice, now } = input;
  const wanted = filter.toLowerCase();
  const matching = tasks.filter(
    (task) => wanted === "" || `${task.id} ${task.description}`.toLowerCase().includes(wanted),
  );
  const running = jobs.filter((job) => job.status === "running" && job.service === null);
  const serving = input.services.filter((job) => job.status === "running");
  const latest = jobs.at(-1);
  const out: Node[] = [];
  if (notice !== "") out.push({ kind: "text", nodeId: "notice", text: notice });
  if (running.length > 0)
    out.push({
      kind: "group",
      nodeId: "running",
      label: `Running (${running.length})`,
      children: runningNodes(running, now, config.services),
    });
  if (serving.length > 0)
    out.push({
      kind: "group",
      nodeId: "services",
      label: `Services (${serving.length})`,
      children: serviceNodes(serving, input.session, now),
    });
  out.push({
    kind: "input",
    nodeId: "search",
    label: "Search tasks",
    value: filter,
    maxBytes: 128,
  });
  let budget = NODE_BUDGET - running.length * 3 - serving.length * 4;
  let hidden = 0;
  const groups: { id: string; label: string; items: readonly Task[] }[] = [
    {
      id: "favorites",
      label: "Favorites",
      items: matching.filter((task) => isFavorite(config, task)),
    },
    ...[...new Set(matching.map((task) => task.source))].map((source) => ({
      id: source,
      label: source,
      items: matching.filter((task) => task.source === source && !isFavorite(config, task)),
    })),
  ];
  for (const group of groups) {
    if (group.items.length === 0) continue;
    const children: Node[] = [];
    for (const task of group.items.slice(0, config.tasksShown)) {
      if (budget < 3) {
        hidden++;
        continue;
      }
      children.push(...taskNodes(task, input));
      budget -= 2;
    }
    const left = group.items.length - Math.min(group.items.length, config.tasksShown);
    hidden += left;
    out.push({
      kind: "group",
      nodeId: `source:${group.id}`,
      label: `${group.label} (${group.items.length})`,
      children,
    });
  }
  if (matching.length === 0)
    out.push({
      kind: "text",
      nodeId: "none",
      text:
        tasks.length === 0
          ? "No tasks found: no package.json scripts, Makefile, justfile, Taskfile, cargo aliases, pyproject scripts or mise tasks in this workspace."
          : `No task matches "${filter}".`,
    });
  if (hidden > 0)
    out.push({
      kind: "text",
      nodeId: "more",
      text: `${hidden} more task${hidden === 1 ? "" : "s"}. Type in Search to narrow the list.`,
    });
  if (latest)
    out.push({
      kind: "group",
      nodeId: "last-output",
      label: "Last output",
      children: outputNodes(latest, config, now),
    });
  out.push({ kind: "button", nodeId: "refresh", label: "Refresh" });
  return out;
}
