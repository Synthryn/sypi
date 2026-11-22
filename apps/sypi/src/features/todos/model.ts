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

/** Collapsed unless flipped: finished phases start collapsed when the setting says so. */
export const phaseCollapsed = (
  phase: TodoPhase,
  flipped: boolean,
  settings: TodosConfig,
): boolean => (settings.phase.collapseDone && phaseFinished(phase)) !== flipped;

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

/** The tasks one `todo` call touches, read from its arguments, and which operation it was. */
export function changesOf(args: Readonly<Record<string, unknown>>): {
  readonly op: "init" | "start" | "done" | "drop" | "append";
  readonly changes: readonly Change[];
} {
  const task = typeof args["task"] === "string" ? args["task"] : undefined;
  switch (args["op"]) {
    case "start":
      return {
        op: "start",
        changes: task === undefined ? [] : [{ status: "in_progress", content: task }],
      };
    case "done":
      return { op: "done", changes: task === undefined ? [] : [{ status: "done", content: task }] };
    case "drop":
      return {
        op: "drop",
        changes: task === undefined ? [] : [{ status: "dropped", content: task }],
      };
    case "append":
      return {
        op: "append",
        changes: strings(args["items"]).map((content) => ({ status: "pending", content })),
      };
    default: {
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
  }
}
