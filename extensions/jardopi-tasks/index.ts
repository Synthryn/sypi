/**
 * jardopi-tasks — ordna-format task manager, in-pi (PLAN ext; re-exposes the
 * former `jardopi task` CLI engine as a tool + command after T-081 retired the
 * CLI). One `tasks` tool (op: list|show|create|move|assign|commit) and a
 * human-facing `/tasks` command, both operating on the nearest `.ordna` project
 * at/above the session cwd. File backend only; format is byte-compatible with
 * ordna (https://github.com/FreHilm/ordna, MIT).
 */
import { type Static, Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { TaskDoc } from "./frontmatter.ts";
import {
  assignTask,
  commitTasks,
  createTask,
  listTasks,
  moveTask,
  openStore,
  readTask,
  type TaskStore,
} from "./store.ts";

/** `T-032 doing !low @jarod Title` — one compact line per task. */
function line(doc: TaskDoc): string {
  const meta = doc.meta;
  const parts = [meta.id, meta.status];
  if (meta.priority !== null) parts.push(`!${meta.priority}`);
  if (meta.assignee !== null) parts.push(`@${meta.assignee}`);
  parts.push(meta.title);
  return parts.join(" ");
}

function showTask(store: TaskStore, id: string): string {
  const doc = readTask(store, id);
  const meta = doc.meta;
  const header =
    `${line(doc)}\n` +
    `tags:${meta.tags.join(",") || "-"} deps:${meta.depends_on.join(",") || "-"} ` +
    `${meta.created_at}→${meta.updated_at}`;
  const body = doc.body.trim();
  return body === "" ? header : `${header}\n\n${body}`;
}

interface ListFilter {
  status?: string;
  assignee?: string;
  tag?: string;
}

function listLines(store: TaskStore, filter: ListFilter): string {
  const docs = listTasks(store).filter(
    (doc) =>
      (filter.status === undefined || doc.meta.status === filter.status) &&
      (filter.assignee === undefined || doc.meta.assignee === filter.assignee) &&
      (filter.tag === undefined || doc.meta.tags.includes(filter.tag)),
  );
  return docs.length === 0 ? "no tasks" : docs.map(line).join("\n");
}

const parameters = Type.Object({
  op: Type.Union(
    [
      Type.Literal("list"),
      Type.Literal("show"),
      Type.Literal("create"),
      Type.Literal("move"),
      Type.Literal("assign"),
      Type.Literal("commit"),
    ],
    {
      description:
        "list: compact task list (filter with status/assignee/tag) · show: full task by id · " +
        "create: new task from title · move: set a task's status · assign: set/clear assignee · " +
        "commit: git-commit the tasks dir",
    },
  ),
  id: Type.Optional(Type.String({ description: "task id, e.g. T-032 or 32 (show/move/assign)" })),
  title: Type.Optional(Type.String({ description: "task title (create)" })),
  status: Type.Optional(
    Type.String({ description: "create: initial status · move: target status · list: filter" }),
  ),
  priority: Type.Optional(
    Type.Union([Type.Literal("high"), Type.Literal("medium"), Type.Literal("low")], {
      description: "create priority",
    }),
  ),
  assignee: Type.Optional(Type.String({ description: "create assignee · list: filter" })),
  tags: Type.Optional(
    Type.Array(Type.String(), { description: "create tags · list: filter (first)" }),
  ),
  dependsOn: Type.Optional(Type.Array(Type.String(), { description: "create dependency ids" })),
  name: Type.Optional(Type.String({ description: "assign: assignee name (omit to unassign)" })),
  message: Type.Optional(Type.String({ description: "commit message" })),
});

type Params = Static<typeof parameters>;

/** Run one op against the store, returning compact text. Throws Error on bad input. */
function runOp(store: TaskStore, params: Params): string {
  switch (params.op) {
    case "list":
      return listLines(store, {
        ...(params.status !== undefined ? { status: params.status } : {}),
        ...(params.assignee !== undefined ? { assignee: params.assignee } : {}),
        ...(params.tags?.[0] !== undefined ? { tag: params.tags[0] } : {}),
      });
    case "show": {
      if (params.id === undefined) throw new Error("op:show requires id");
      return showTask(store, params.id);
    }
    case "create": {
      const title = params.title?.trim();
      if (title === undefined || title === "") throw new Error("op:create requires title");
      const doc = createTask(store, {
        title,
        ...(params.status !== undefined ? { status: params.status } : {}),
        ...(params.priority !== undefined ? { priority: params.priority } : {}),
        ...(params.assignee !== undefined ? { assignee: params.assignee } : {}),
        ...(params.tags !== undefined ? { tags: params.tags } : {}),
        ...(params.dependsOn !== undefined ? { dependsOn: params.dependsOn } : {}),
      });
      return `${doc.meta.id} created`;
    }
    case "move": {
      if (params.id === undefined || params.status === undefined) {
        throw new Error("op:move requires id and status");
      }
      return `${moveTask(store, params.id, params.status).meta.id} → ${params.status}`;
    }
    case "assign": {
      if (params.id === undefined) throw new Error("op:assign requires id");
      const doc = assignTask(store, params.id, params.name ?? null);
      return params.name === undefined
        ? `${doc.meta.id} unassigned`
        : `${doc.meta.id} → @${params.name}`;
    }
    case "commit":
      return commitTasks(store, params.message);
  }
}

// ── command arg parsing (ports the retired CLI's flag grammar) ──────────────
const VALUE_FLAGS: Record<string, string> = {
  "-s": "-s",
  "--status": "-s",
  "-a": "-a",
  "--assignee": "-a",
  "-p": "-p",
  "--priority": "-p",
  "-m": "-m",
  "--message": "-m",
  "-t": "-t",
  "--tag": "-t",
  "-d": "-d",
  "--depends-on": "-d",
};
const MULTI_FLAGS = new Set(["-t", "-d"]);

interface ParsedArgs {
  positional: string[];
  single: Map<string, string>;
  multi: Map<string, string[]>;
}

function parseArgs(tokens: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = { positional: [], single: new Map(), multi: new Map() };
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    const flag = VALUE_FLAGS[token];
    if (flag === undefined) {
      if (token.startsWith("-")) throw new Error(`unknown flag "${token}"`);
      parsed.positional.push(token);
      continue;
    }
    index += 1;
    const value = tokens[index];
    if (value === undefined) throw new Error(`flag ${token} needs a value`);
    if (MULTI_FLAGS.has(flag)) parsed.multi.set(flag, [...(parsed.multi.get(flag) ?? []), value]);
    else parsed.single.set(flag, value);
  }
  return parsed;
}

const PRIORITIES = new Set(["high", "medium", "low"]);

/** Map a parsed `/tasks` invocation to tool Params. Throws Error on misuse. */
function commandParams(sub: string, args: ParsedArgs): Params {
  const status = args.single.get("-s");
  const assignee = args.single.get("-a");
  const tags = args.multi.get("-t");
  const dependsOn = args.multi.get("-d");
  switch (sub) {
    case "list":
    case "ls":
      return {
        op: "list",
        ...(status !== undefined ? { status } : {}),
        ...(assignee !== undefined ? { assignee } : {}),
        ...(tags !== undefined ? { tags } : {}),
      };
    case "show": {
      const id = args.positional[0];
      if (id === undefined) throw new Error("usage: /tasks show <id>");
      return { op: "show", id };
    }
    case "create": {
      const title = args.positional.join(" ").trim();
      if (title === "") throw new Error("usage: /tasks create <title…>");
      const priority = args.single.get("-p");
      if (priority !== undefined && !PRIORITIES.has(priority)) {
        throw new Error(`invalid priority "${priority}" (high | medium | low)`);
      }
      return {
        op: "create",
        title,
        ...(status !== undefined ? { status } : {}),
        // Narrowed to the literal union by the PRIORITIES membership check above.
        ...(priority !== undefined ? { priority: priority as "high" | "medium" | "low" } : {}),
        ...(assignee !== undefined ? { assignee } : {}),
        ...(tags !== undefined ? { tags } : {}),
        ...(dependsOn !== undefined ? { dependsOn } : {}),
      };
    }
    case "move": {
      const [id, target] = args.positional;
      if (id === undefined || target === undefined)
        throw new Error("usage: /tasks move <id> <status>");
      return { op: "move", id, status: target };
    }
    case "assign": {
      const [id, name] = args.positional;
      if (id === undefined) throw new Error("usage: /tasks assign <id> [name]");
      return { op: "assign", id, ...(name !== undefined ? { name } : {}) };
    }
    case "commit": {
      const message = args.single.get("-m");
      return { op: "commit", ...(message !== undefined ? { message } : {}) };
    }
    default:
      throw new Error(
        `unknown subcommand "${sub}" (list | show | create | move | assign | commit)`,
      );
  }
}

const USAGE =
  "ordna-format tasks (nearest .ordna project). " +
  "/tasks list [-s status] [-a assignee] [-t tag] · /tasks show <id> · " +
  "/tasks create <title…> [-p prio] [-s status] [-a name] [-t tag]… [-d id]… · " +
  "/tasks move <id> <status> · /tasks assign <id> [name] · /tasks commit [-m msg]";

export default function (pi: ExtensionAPI): void {
  pi.registerTool({
    name: "tasks",
    label: "Tasks",
    description:
      "ordna-format task manager over the nearest .ordna project. tasks op:list|show|create|" +
      "move|assign|commit. Use it to read and update the project's task board.",
    parameters,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      try {
        const store = openStore(ctx.cwd);
        const text = runOp(store, params);
        return { content: [{ type: "text", text }], details: { op: params.op } };
      } catch (error) {
        return {
          content: [{ type: "text", text: (error as Error).message }],
          details: undefined,
          isError: true,
        };
      }
    },
  });

  pi.registerCommand("tasks", {
    description: "ordna-format tasks: /tasks list|show|create|move|assign|commit",
    handler: async (args, ctx): Promise<void> => {
      const tokens = args
        .trim()
        .split(/\s+/)
        .filter((token) => token !== "");
      const [sub, ...rest] = tokens;
      if (sub === undefined || sub === "help") {
        ctx.ui.notify(USAGE, "info");
        return;
      }
      try {
        const params = commandParams(sub, parseArgs(rest));
        const store = openStore(ctx.cwd);
        ctx.ui.notify(runOp(store, params), "info");
      } catch (error) {
        ctx.ui.notify((error as Error).message, "warning");
      }
    },
  });
}
