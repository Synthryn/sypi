import type { Entities } from "./entities.ts";

/**
 * What the runtime projection reports, already addressed by stable IDs. `seq` is per session and
 * strictly increasing; a replay or reconnect may redeliver any suffix and the reducer drops it.
 */
interface Base {
  readonly sessionId: string;
  readonly seq: number;
}

export type UiEvent =
  | (Base & { readonly type: "session.opened"; readonly title: string })
  | (Base & {
      readonly type: "message.started";
      readonly messageId: string;
      readonly role: "user" | "assistant" | "system";
    })
  | (Base & {
      readonly type: "block.delta";
      readonly messageId: string;
      readonly blockId: string;
      readonly kind?: "text" | "thinking";
      readonly text: string;
    })
  | (Base & {
      readonly type: "toolcall.started";
      readonly messageId: string;
      readonly toolCallId: string;
      readonly name: string;
      readonly input: string;
    })
  | (Base & {
      readonly type: "toolcall.output";
      readonly toolCallId: string;
      readonly text: string;
    })
  | (Base & {
      readonly type: "toolcall.finished";
      readonly toolCallId: string;
      readonly ok: boolean;
    })
  | (Base & {
      readonly type: "approval.requested";
      readonly approvalId: string;
      readonly toolCallId?: string;
      readonly prompt: string;
    })
  | (Base & {
      readonly type: "approval.resolved";
      readonly approvalId: string;
      readonly approved: boolean;
    })
  | (Base & { readonly type: "run.started"; readonly runId: string })
  | (Base & {
      readonly type: "run.finished";
      readonly runId: string;
      readonly status: "done" | "failed" | "cancelled";
    });

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Tables = { -readonly [K in keyof Entities]: Mutable<Entities[K]> };

/**
 * Applies every event in order as one batch. Tables and entities are copied at most once per batch
 * (so a thousand deltas cost one copy and untouched entities keep their identity); returns the same
 * `entities` reference when nothing changed.
 */
export function applyEvents(entities: Entities, events: readonly UiEvent[]): Entities {
  const tables: Tables = { ...entities } as Tables;
  const copiedTables = new Set<keyof Entities>();
  const owned = new Set<object>();
  let changed = false;

  const table = <K extends keyof Entities>(name: K): Tables[K] => {
    if (!copiedTables.has(name)) {
      tables[name] = { ...tables[name] };
      copiedTables.add(name);
    }
    return tables[name];
  };
  /** The entity as a batch-private mutable copy; `undefined` when it does not exist. */
  const edit = <K extends keyof Entities>(
    name: K,
    id: string,
  ): Mutable<Entities[K][string]> | undefined => {
    const current = tables[name][id] as Mutable<Entities[K][string]> | undefined;
    if (current === undefined || owned.has(current)) return current;
    const copy = { ...current };
    owned.add(copy);
    (table(name) as Record<string, unknown>)[id] = copy;
    return copy;
  };
  const add = <K extends keyof Entities>(
    name: K,
    entity: Entities[K][string] & { id: string },
  ): void => {
    owned.add(entity);
    (table(name) as Record<string, unknown>)[entity.id] = entity;
  };
  const append = (parent: { [k: string]: unknown }, key: string, value: string): void => {
    const list = parent[key] as string[];
    if (list.includes(value)) return;
    if (owned.has(list)) list.push(value);
    else {
      const copy = [...list, value];
      owned.add(copy);
      parent[key] = copy;
    }
  };
  const ensureMessage = (event: Base, messageId: string, role: "user" | "assistant" | "system") => {
    if (tables.messages[messageId] !== undefined) return;
    add("messages", {
      id: messageId,
      sessionId: event.sessionId,
      role,
      blockIds: [],
      toolCallIds: [],
    });
    append(edit("sessions", event.sessionId) as never, "messageIds", messageId);
  };

  for (const event of events) {
    let session = tables.sessions[event.sessionId];
    if (session !== undefined && event.seq <= session.cursor) continue;
    if (session === undefined) {
      add("sessions", { id: event.sessionId, title: "", messageIds: [], runIds: [], cursor: 0 });
    }
    session = edit("sessions", event.sessionId);
    if (session === undefined) continue;
    (session as Mutable<typeof session>).cursor = event.seq;
    changed = true;

    switch (event.type) {
      case "session.opened":
        (session as Mutable<typeof session>).title = event.title;
        break;
      case "message.started":
        ensureMessage(event, event.messageId, event.role);
        break;
      case "block.delta": {
        ensureMessage(event, event.messageId, "assistant");
        const block = edit("blocks", event.blockId);
        if (block === undefined) {
          add("blocks", {
            id: event.blockId,
            messageId: event.messageId,
            kind: event.kind ?? "text",
            text: event.text,
          });
          append(edit("messages", event.messageId) as never, "blockIds", event.blockId);
        } else block.text += event.text;
        break;
      }
      case "toolcall.started":
        ensureMessage(event, event.messageId, "assistant");
        if (tables.toolCalls[event.toolCallId] === undefined) {
          add("toolCalls", {
            id: event.toolCallId,
            messageId: event.messageId,
            name: event.name,
            input: event.input,
            output: "",
            status: "running",
          });
          append(edit("messages", event.messageId) as never, "toolCallIds", event.toolCallId);
        }
        break;
      case "toolcall.output": {
        const call = edit("toolCalls", event.toolCallId);
        if (call !== undefined) call.output += event.text;
        break;
      }
      case "toolcall.finished": {
        const call = edit("toolCalls", event.toolCallId);
        if (call !== undefined) call.status = event.ok ? "done" : "failed";
        break;
      }
      case "approval.requested":
        if (tables.approvals[event.approvalId] === undefined) {
          add("approvals", {
            id: event.approvalId,
            sessionId: event.sessionId,
            toolCallId: event.toolCallId,
            prompt: event.prompt,
            status: "pending",
          });
        }
        break;
      case "approval.resolved": {
        const approval = edit("approvals", event.approvalId);
        if (approval !== undefined) approval.status = event.approved ? "approved" : "denied";
        break;
      }
      case "run.started":
        if (tables.runs[event.runId] === undefined) {
          add("runs", { id: event.runId, sessionId: event.sessionId, status: "running" });
          append(session as never, "runIds", event.runId);
        }
        break;
      case "run.finished": {
        const run = edit("runs", event.runId);
        if (run !== undefined) run.status = event.status;
        break;
      }
    }
  }
  return changed ? tables : entities;
}
