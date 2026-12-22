import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  EventHistoryIdentity,
  TodoPhase,
  TodoStatus,
} from "../../../protocol/src/event-contract.ts";

export type { TodoPhase };

export const TODO_OPERATIONS = ["init", "start", "done", "drop", "rm", "append", "view"] as const;
type TodoOperation = (typeof TODO_OPERATIONS)[number];

/** Model-facing arguments; tasks are addressed by their verbatim content, never by generated ids. */
export type TodoArguments = {
  readonly op: TodoOperation;
  readonly phases?: readonly { readonly name: string; readonly items: readonly string[] }[];
  readonly phase?: string;
  readonly task?: string;
  readonly items?: readonly string[];
};

const DEFAULT_PHASE = "Tasks";
const MAX_TEXT = 1024;
const MAX_PHASES = 64;
const MAX_ITEMS = 256;

type TodoApplyResult =
  | { readonly ok: true; readonly phases: readonly TodoPhase[] }
  | { readonly ok: false; readonly errors: readonly string[] };

interface MutableItem {
  content: string;
  status: TodoStatus;
}
interface MutablePhase {
  name: string;
  items: MutableItem[];
}

function clone(phases: readonly TodoPhase[]): MutablePhase[] {
  return phases.map((phase) => ({
    name: phase.name,
    items: phase.items.map((item) => ({ content: item.content, status: item.status })),
  }));
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_TEXT;
}

function stringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(text);
}

/**
 * Checks untrusted model arguments. A field the model leaves unused may be absent or null (strict
 * provider schemas force every property to be present), but a present field must be well formed.
 */
export function parseTodoArguments(
  value: Readonly<Record<string, unknown>>,
): TodoArguments | { readonly error: string } {
  const present = (key: string): unknown => (value[key] === null ? undefined : value[key]);
  const op = value["op"];
  if (!TODO_OPERATIONS.includes(op as TodoOperation))
    return { error: `op must be one of ${TODO_OPERATIONS.join(", ")}` };
  const phases = present("phases");
  const phase = present("phase");
  const task = present("task");
  const items = present("items");
  if (phase !== undefined && !text(phase)) return { error: "phase must be a non-empty string" };
  if (task !== undefined && !text(task)) return { error: "task must be a non-empty string" };
  if (items !== undefined && !stringList(items))
    return { error: "items must be a list of non-empty strings" };
  if (phases !== undefined) {
    const valid =
      Array.isArray(phases) &&
      phases.every((entry: unknown) => {
        if (entry === null || typeof entry !== "object") return false;
        const fields = entry as Record<string, unknown>;
        return text(fields["name"]) && stringList(fields["items"]);
      });
    if (!valid) return { error: "phases must be a list of { name, items } entries" };
  }
  return {
    op: op as TodoOperation,
    ...(phases === undefined ? {} : { phases: phases as NonNullable<TodoArguments["phases"]> }),
    ...(phase === undefined ? {} : { phase }),
    ...(task === undefined ? {} : { task }),
    ...(items === undefined ? {} : { items }),
  };
}

function find(phases: MutablePhase[], content: string) {
  for (const phase of phases) {
    const item = phase.items.find((candidate) => candidate.content === content);
    if (item) return { phase, item };
  }
  return undefined;
}

// Exactly one task is active: keep the earliest in-progress task, else promote the first pending.
function normalize(phases: MutablePhase[]): void {
  const all = phases.flatMap((phase) => phase.items);
  const active = all.filter((item) => item.status === "in_progress");
  for (const extra of active.slice(1)) extra.status = "pending";
  if (active.length === 0) {
    const first = all.find((item) => item.status === "pending");
    if (first) first.status = "in_progress";
  }
}

/** Applies one operation atomically: any error leaves the list untouched. */
export function applyTodoOperation(
  current: readonly TodoPhase[],
  args: TodoArguments,
): TodoApplyResult {
  const phases = clone(current);
  const errors: string[] = [];
  const targets = (): string[] =>
    args.task === undefined ? [...new Set(args.items)] : [args.task];

  if (args.op === "init") {
    if (!args.phases?.length) errors.push("init needs phases with at least one item each");
    const seenPhases = new Set<string>();
    const seenItems = new Set<string>();
    phases.length = 0;
    for (const entry of args.phases ?? []) {
      if (seenPhases.has(entry.name)) errors.push(`Duplicate phase "${entry.name}"`);
      seenPhases.add(entry.name);
      if (entry.items.length === 0) errors.push(`Phase "${entry.name}" has no items`);
      for (const content of entry.items) {
        if (seenItems.has(content)) errors.push(`Duplicate task "${content}"`);
        seenItems.add(content);
      }
      phases.push({
        name: entry.name,
        items: entry.items.map((content) => ({ content, status: "pending" })),
      });
    }
  } else if (args.op === "append") {
    if (!args.items?.length) errors.push("append needs items");
    const fresh = new Set<string>();
    for (const content of args.items ?? []) {
      if (fresh.has(content) || find(phases, content))
        errors.push(`Task "${content}" already exists`);
      fresh.add(content);
    }
    if (errors.length === 0) {
      const name =
        args.phase ??
        phases.find((phase) => phase.items.some((item) => item.status === "in_progress"))?.name ??
        phases.at(-1)?.name ??
        DEFAULT_PHASE;
      let phase = phases.find((candidate) => candidate.name === name);
      if (!phase) phases.push((phase = { name, items: [] }));
      for (const content of args.items ?? []) phase.items.push({ content, status: "pending" });
    }
  } else {
    const names = targets();
    const hits = names.map((content) => ({ content, hit: find(phases, content) }));
    if (args.op === "view") {
      // Read-only: the list is returned unchanged.
    } else if (args.op === "start" && names.length !== 1)
      errors.push("start takes exactly one task: only one task can be in progress");
    else if (names.length === 0 && args.phase !== undefined) {
      const phase = phases.find((candidate) => candidate.name === args.phase);
      if (!phase) errors.push(`Phase "${args.phase}" not found`);
      else if (args.op === "rm") phases.splice(phases.indexOf(phase), 1);
      else
        for (const item of phase.items) {
          if (item.status === "pending" || item.status === "in_progress")
            item.status = args.op === "done" ? "done" : "dropped";
        }
    } else if (names.length === 0) errors.push(`${args.op} needs a task, items or a phase`);
    else {
      for (const { content, hit } of hits) {
        if (!hit) errors.push(`Task "${content}" not found; pass its full text exactly`);
      }
      if (errors.length === 0) {
        for (const { hit } of hits) {
          if (!hit) continue;
          if (args.op === "start") {
            for (const phase of phases)
              for (const item of phase.items)
                if (item.status === "in_progress") item.status = "pending";
            hit.item.status = "in_progress";
          } else if (args.op === "rm") hit.phase.items.splice(hit.phase.items.indexOf(hit.item), 1);
          else hit.item.status = args.op === "done" ? "done" : "dropped";
        }
        if (args.op === "rm")
          phases.splice(0, phases.length, ...phases.filter((p) => p.items.length));
      }
    }
  }
  if (phases.length > MAX_PHASES || phases.some((phase) => phase.items.length > MAX_ITEMS))
    errors.push(`list exceeds ${MAX_PHASES} phases or ${MAX_ITEMS} items per phase`);
  if (errors.length > 0) return { ok: false, errors };
  normalize(phases);
  return { ok: true, phases };
}

/** Compact model-facing list: `Phase done/total` headings over `[x] done, [>] active, [ ] pending, [-] dropped`. */
export function formatTodos(phases: readonly TodoPhase[]): string {
  const mark = { done: "[x]", in_progress: "[>]", pending: "[ ]", dropped: "[-]" } as const;
  return phases
    .map((phase) => {
      const done = phase.items.filter((item) => item.status === "done").length;
      return [
        `${phase.name} ${done}/${phase.items.length}`,
        ...phase.items.map((item) => `${mark[item.status]} ${item.content}`),
      ].join("\n");
    })
    .join("\n");
}

/** The tasks still to do (pending or active), in list order. */
export function openTodoTasks(phases: readonly TodoPhase[]): readonly string[] {
  return phases.flatMap((phase) =>
    phase.items
      .filter((item) => item.status === "pending" || item.status === "in_progress")
      .map((item) => item.content),
  );
}

/** Short model-facing receipt: progress counts plus what is active. */
export function summarizeTodos(phases: readonly TodoPhase[]): string {
  const items = phases.flatMap((phase) => phase.items);
  if (items.length === 0) return "Todo list is empty.";
  const finished = items.filter((item) => item.status === "done" || item.status === "dropped");
  const active = items.find((item) => item.status === "in_progress");
  return `${finished.length}/${items.length} finished; ${
    active ? `in progress: "${active.content}"` : "all finished"
  }.`;
}

function validPhases(value: unknown): value is readonly TodoPhase[] {
  return (
    Array.isArray(value) &&
    value.every(
      (phase: unknown) =>
        phase !== null &&
        typeof phase === "object" &&
        text((phase as TodoPhase).name) &&
        Array.isArray((phase as TodoPhase).items) &&
        (phase as TodoPhase).items.every(
          (item) =>
            text(item?.content) &&
            ["pending", "in_progress", "done", "dropped"].includes(item.status),
        ),
    )
  );
}

/** The key one conversation's todo list is stored under. */
export function todoSessionKey(identity: EventHistoryIdentity): string {
  return JSON.stringify([identity.runtimeId, identity.historyId, identity.sessionId]);
}

/**
 * Per-session todo lists in an append-only JSON-lines journal: every accepted operation appends its
 * resulting snapshot, and reload reads the last intact line. A torn tail has no newline, so the next
 * snapshot joins it and is unreadable too; the one after that is whole.
 */
export class TodoStore {
  readonly #directory: string;
  readonly #cache = new Map<string, readonly TodoPhase[]>();
  /** Journals whose last line was not ended: the next snapshot must not join it. */
  readonly #torn = new Set<string>();

  constructor(directory: string) {
    this.#directory = directory;
  }

  #file(sessionKey: string): string {
    // A digest-free, filesystem-safe name; the key is runtime-owned, never model-controlled.
    return join(this.#directory, `${encodeURIComponent(sessionKey)}.jsonl`);
  }

  read(sessionKey: string): readonly TodoPhase[] {
    const cached = this.#cache.get(sessionKey);
    if (cached) return cached;
    let phases: readonly TodoPhase[] = [];
    let journal = "";
    try {
      journal = readFileSync(this.#file(sessionKey), "utf8");
    } catch (error) {
      // No journal yet means an empty list; any other failure must not look like one.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (journal && !journal.endsWith("\n")) this.#torn.add(sessionKey);
    for (const line of journal.split("\n")) {
      if (!line) continue;
      try {
        const parsed: unknown = JSON.parse(line);
        if (validPhases(parsed)) phases = parsed;
      } catch {
        // A torn or corrupt line is skipped; the previous intact snapshot stays current.
      }
    }
    this.#cache.set(sessionKey, phases);
    return phases;
  }

  apply(sessionKey: string, args: TodoArguments): TodoApplyResult {
    const result = applyTodoOperation(this.read(sessionKey), args);
    if (!result.ok) return result;
    if (args.op === "view") return result;
    mkdirSync(this.#directory, { recursive: true, mode: 0o700 });
    const lead = this.#torn.has(sessionKey) ? "\n" : "";
    // A failed write may leave half a line, so the mark stays until the append returns.
    this.#torn.add(sessionKey);
    appendFileSync(this.#file(sessionKey), `${lead}${JSON.stringify(result.phases)}\n`, {
      mode: 0o600,
    });
    this.#torn.delete(sessionKey);
    this.#cache.set(sessionKey, result.phases);
    return result;
  }
}
