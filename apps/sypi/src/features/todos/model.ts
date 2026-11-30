import type { TodoPhase, TodoStatus } from "../../state/entities.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { TodosConfig } from "../../config/domains/todos.ts";

/** Drawer name under which a session remembers that its todo list is collapsed. */
export const COLLAPSED = "todos.collapsed";

/** Drawer name of one phase the user flipped away from its automatic state. */
export const phaseKey = (name: string): string => `todos.phase:${name}`;

export const fill = (template: string, values: Readonly<Record<string, string | number>>): string =>
  template.replace(/\{(\w+)\}/gu, (match, key: string) => String(values[key] ?? match));

export const phaseDone = (phase: TodoPhase): number =>
  phase.items.filter((item) => item.status === "done").length;

/** A phase whose every task is done or dropped (an empty phase is not finished). */
export const phaseFinished = (phase: TodoPhase): boolean =>
  phase.items.length > 0 &&
  phase.items.every((item) => item.status === "done" || item.status === "dropped");

/** Only the current phase is open by default; the user's flip inverts that for one phase. */
export const phaseCollapsed = (
  phase: TodoPhase,
  flipped: boolean,
  settings: TodosConfig,
  current: TodoPhase | undefined,
): boolean => (settings.phase.collapseOthers && phase !== current) !== flipped;

/** Flips one drawer of the active session. */
export function flipDrawer(client: ClientStore, name: string): boolean {
  const sessionId = client.get().activeSessionId;
  if (sessionId === undefined) return false;
  client.setDrawer(sessionId, name, !(name in (client.get().ui[sessionId]?.drawers ?? {})));
  return true;
}

/** The phase a keyboard toggle means: the one holding the active task, else the first unfinished. */
export function currentPhase(phases: readonly TodoPhase[]): TodoPhase | undefined {
  return (
    phases.find((phase) => phase.items.some((item) => item.status === "in_progress")) ??
    phases.find((phase) => !phaseFinished(phase)) ??
    phases[0]
  );
}

export interface Change {
  readonly status: TodoStatus;
  readonly content: string;
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

const STATUS = { start: "in_progress", done: "done", drop: "dropped", rm: "dropped" } as const;

export type TodoCardOp = "init" | "start" | "done" | "drop" | "rm" | "append" | "view";

/** The tasks one `todo` call touches, read from its arguments, and which operation it was. */
export function changesOf(args: Readonly<Record<string, unknown>>): {
  readonly op: TodoCardOp;
  readonly changes: readonly Change[];
} {
  const op = args["op"];
  if (op === "start" || op === "done" || op === "drop" || op === "rm") {
    const tasks = typeof args["task"] === "string" ? [args["task"]] : strings(args["items"]);
    const named = tasks.length > 0 ? tasks : strings([args["phase"]]);
    return { op, changes: named.map((content) => ({ status: STATUS[op], content })) };
  }
  if (op === "append") {
    return {
      op,
      changes: strings(args["items"]).map((content) => ({ status: "pending", content })),
    };
  }
  if (op === "view") return { op, changes: [] };
  const phases = Array.isArray(args["phases"]) ? (args["phases"] as unknown[]) : [];
  return {
    op: "init",
    changes: phases.flatMap((phase) =>
      typeof phase === "object" && phase !== null
        ? strings((phase as Record<string, unknown>)["items"]).map((content) => ({
            status: "pending" as const,
            content,
          }))
        : [],
    ),
  };
}
