/**
 * Deterministic package-level subagent loop for zero-optional artifact proofs.
 *
 * This is deliberately a mock executor, not a second child-process manager.
 * The production manager plugs into the same `SubagentToolAdapter` contract;
 * package and artifact tests use this loop to prove every `agent` operation
 * without consulting an extension loader or user state.
 *
 * In-repo test double only: it is never part of the package's published API,
 * so a consumer's mock must not be shaped by changes made here.
 */
import type {
  SubagentToolAdapter,
  SubagentToolParams,
  SubagentToolResult,
} from "./tools/subagent.ts";

export type SubagentMockStatus = "running" | "done" | "cancelled";

export interface SubagentMockRecord {
  readonly id: string;
  readonly name: string;
  readonly task: string;
  readonly ticket: string | undefined;
  readonly worktree: boolean;
  readonly authorityCeiling: string;
  readonly messages: readonly string[];
  readonly status: SubagentMockStatus;
  readonly result: string | undefined;
}

export interface SubagentMockLoopOptions {
  /** The parent authority owns the ceiling derivation; the loop only records it. */
  readonly childCeiling?: (tools: readonly string[] | undefined) => string;
  /** The child tool ceiling requested by every spawned mock. */
  readonly allowedTools?: readonly string[];
}

interface MutableRecord {
  readonly id: string;
  readonly name: string;
  readonly task: string;
  readonly ticket: string | undefined;
  readonly worktree: boolean;
  readonly authorityCeiling: string;
  readonly messages: string[];
  status: SubagentMockStatus;
  result: string | undefined;
}

function text(value: string, op: string, id?: string, count?: number): SubagentToolResult {
  return {
    content: [{ type: "text", text: value }],
    details: { op, ...(id === undefined ? {} : { id }), ...(count === undefined ? {} : { count }) },
  };
}

function failure(message: string, op: string, id?: string): SubagentToolResult {
  return { ...text(message, op, id), isError: true };
}

function snapshot(record: MutableRecord): SubagentMockRecord {
  return {
    id: record.id,
    name: record.name,
    task: record.task,
    ticket: record.ticket,
    worktree: record.worktree,
    authorityCeiling: record.authorityCeiling,
    messages: [...record.messages],
    status: record.status,
    result: record.result,
  };
}

/**
 * A fully deterministic adapter for package and release-artifact mock loops.
 * It is intentionally injectable and never installed by default in an agent
 * session, so production execution cannot silently become an in-memory child.
 */
export class SubagentMockLoop implements SubagentToolAdapter {
  private readonly recordsById = new Map<string, MutableRecord>();
  private readonly questions: string[] = [];
  private readonly deriveCeiling: (tools: readonly string[] | undefined) => string;
  private readonly allowedTools: readonly string[] | undefined;
  private nextId = 1;

  constructor(options: SubagentMockLoopOptions = {}) {
    this.deriveCeiling = options.childCeiling ?? (() => "{}");
    this.allowedTools = options.allowedTools;
  }

  get catalog(): string {
    return " Agents: mock — Deterministic package proof executor.";
  }

  records(): readonly SubagentMockRecord[] {
    return [...this.recordsById.values()].map(snapshot);
  }

  questionsAsked(): readonly string[] {
    return [...this.questions];
  }

  settle(id: string, result: string): boolean {
    const record = this.recordsById.get(id);
    if (record === undefined || record.status !== "running") return false;
    record.status = "done";
    record.result = result;
    return true;
  }

  async execute(
    params: SubagentToolParams,
    _ctx: never,
    signal: AbortSignal | undefined,
  ): Promise<SubagentToolResult> {
    if (signal?.aborted) return failure("subagents: request cancelled", params.op);
    switch (params.op) {
      case "spawn":
        return this.spawn(params, signal);
      case "list":
        return text(JSON.stringify(this.records()), "list", undefined, this.recordsById.size);
      case "status":
      case "wait":
        return this.status(params.op, params.id);
      case "cancel":
        return this.cancel(params.id);
      case "send":
        return this.send(params.id, params.message);
      case "merge":
        return this.merge(params.id);
      case "collisions":
        return this.collisions(params.tickets);
      case "ask":
        return this.ask(params.question);
      case "ping":
        return failure("subagents: ping requires a live parent channel", "ping");
    }
  }

  private spawn(params: SubagentToolParams, signal: AbortSignal | undefined): SubagentToolResult {
    if (
      params.name === undefined ||
      params.name === "" ||
      params.task === undefined ||
      params.task === ""
    ) {
      return failure("subagents: spawn requires name and task", "spawn");
    }
    const id = `mock-${this.nextId++}`;
    const record: MutableRecord = {
      id,
      name: params.name,
      task: params.task,
      ticket: params.ticket,
      worktree: params.worktree === true,
      authorityCeiling: this.deriveCeiling(this.allowedTools),
      messages: [],
      status: "running",
      result: undefined,
    };
    this.recordsById.set(id, record);
    signal?.addEventListener(
      "abort",
      () => {
        if (record.status === "running") record.status = "cancelled";
      },
      { once: true },
    );
    return text(JSON.stringify(snapshot(record)), "spawn", id);
  }

  private status(op: "status" | "wait", id: string | undefined): SubagentToolResult {
    if (id === undefined) return failure(`subagents: ${op} requires id`, op);
    const record = this.recordsById.get(id);
    return record === undefined
      ? failure(`subagents: unknown agent ${id}`, op, id)
      : text(JSON.stringify(snapshot(record)), op, id);
  }

  private cancel(id: string | undefined): SubagentToolResult {
    if (id === undefined) return failure("subagents: cancel requires id", "cancel");
    const record = this.recordsById.get(id);
    if (record === undefined) return failure(`subagents: unknown agent ${id}`, "cancel", id);
    if (record.status === "running") record.status = "cancelled";
    return text(JSON.stringify(snapshot(record)), "cancel", id);
  }

  private send(id: string | undefined, message: string | undefined): SubagentToolResult {
    if (id === undefined || message === undefined || message === "")
      return failure("subagents: send requires id and message", "send", id);
    const record = this.recordsById.get(id);
    if (record === undefined) return failure(`subagents: unknown agent ${id}`, "send", id);
    if (record.status !== "running")
      return failure(`subagents: agent ${id} is not running`, "send", id);
    record.messages.push(message);
    return text(JSON.stringify(snapshot(record)), "send", id);
  }

  private merge(id: string | undefined): SubagentToolResult {
    if (id === undefined) return failure("subagents: merge requires id", "merge");
    const record = this.recordsById.get(id);
    if (record === undefined) return failure(`subagents: unknown agent ${id}`, "merge", id);
    if (record.status !== "done")
      return failure(`subagents: agent ${id} has not finished`, "merge", id);
    return text(JSON.stringify(snapshot(record)), "merge", id);
  }

  private collisions(tickets: readonly string[] | undefined): SubagentToolResult {
    const requested = tickets === undefined ? undefined : new Set(tickets);
    const collisions = [...this.recordsById.values()]
      .filter(
        (record) =>
          record.ticket !== undefined && (requested === undefined || requested.has(record.ticket)),
      )
      .reduce<Record<string, string[]>>((result, record) => {
        const ticket = record.ticket;
        if (ticket !== undefined) (result[ticket] ??= []).push(record.id);
        return result;
      }, {});
    const overlapping = Object.fromEntries(
      Object.entries(collisions).filter(([, ids]) => ids.length > 1),
    );
    return text(
      JSON.stringify(overlapping),
      "collisions",
      undefined,
      Object.keys(overlapping).length,
    );
  }

  private ask(question: string | undefined): SubagentToolResult {
    if (question === undefined || question === "")
      return failure("subagents: ask requires question", "ask");
    this.questions.push(question);
    return text("subagents: question queued", "ask", undefined, this.questions.length);
  }
}

/** Create the injectable zero-extension mock-loop adapter. */
export function createSubagentMockLoop(options?: SubagentMockLoopOptions): SubagentMockLoop {
  return new SubagentMockLoop(options);
}
