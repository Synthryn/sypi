import { type Static, Type } from "typebox";

export const taskParameters = Type.Object({
  op: Type.Union([
    Type.Literal("list"),
    Type.Literal("show"),
    Type.Literal("create"),
    Type.Literal("move"),
    Type.Literal("assign"),
    Type.Literal("commit"),
    Type.Literal("reconcile"),
  ]),
  id: Type.Optional(Type.String()),
  title: Type.Optional(Type.String()),
  status: Type.Optional(Type.String()),
  priority: Type.Optional(
    Type.Union([Type.Literal("high"), Type.Literal("medium"), Type.Literal("low")]),
  ),
  assignee: Type.Optional(Type.String()),
  tags: Type.Optional(Type.Array(Type.String())),
  dependsOn: Type.Optional(Type.Array(Type.String())),
  name: Type.Optional(Type.String()),
  message: Type.Optional(Type.String()),
});

export type TaskParams = Static<typeof taskParameters>;

const VALUE_FLAGS: Readonly<Record<string, string>> = {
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
  readonly positional: string[];
  readonly single: Map<string, string>;
  readonly multi: Map<string, string[]>;
}

export function parseTaskArgs(tokens: readonly string[]): ParsedArgs {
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

export function taskCommandParams(sub: string, args: ParsedArgs): TaskParams {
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
    case "reconcile":
      return { op: "reconcile" };
    default:
      throw new Error(
        `unknown subcommand "${sub}" (board | list | show | create | move | assign | commit | reconcile)`,
      );
  }
}

export const TASKS_USAGE =
  "shared markdown task board for approved /plan groups and standalone tasks " +
  "(in-repo source if present, else per-repo ~/.sypi store). Approved /plan steps " +
  "keep their plan:<slug> tag so the group can be filtered here. " +
  "/tasks — editable Kanban · /tasks board — Kanban (read-only text without TUI) · " +
  "/tasks list [-s status] [-a assignee] [-t tag] · /tasks show <id> · " +
  "/tasks create <title…> [-p prio] [-s status] [-a name] [-t tag]… [-d id]… · " +
  "/tasks move <id> <status> · /tasks assign <id> [name] · /tasks commit [-m msg] · " +
  "/tasks reconcile";
