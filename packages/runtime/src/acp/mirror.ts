import { isAbsolute, relative, resolve, sep } from "node:path";
import { isRecord } from "../../../protocol/src/value-guards.ts";
import type { AcpContent, AcpToolFrame } from "./frames.ts";

type ActionStatus = "running" | "completed" | "failed" | "stopped";

export interface ActionDiff {
  readonly path: string;
  readonly oldText: string | null;
  readonly newText: string;
}

/** One edit, command or lookup the agent ran by itself, as the transcript shows it. */
export interface ActionCard {
  readonly id: string;
  /** The tool name a card is drawn for: `edit`, `command`, `read`, `search`, `fetch`, or the agent's own kind. */
  readonly tool: string;
  /** The workspace-relative file, or the command line; empty when the agent named none. */
  readonly target: string;
  readonly title: string;
  readonly status: ActionStatus;
  readonly diff?: ActionDiff;
  readonly output?: string;
  readonly exitCode?: number;
}

export interface MirrorSink {
  started(card: ActionCard): void;
  settled(card: ActionCard): void;
}

const TOOL_OF_KIND: Readonly<Record<string, string>> = {
  read: "read",
  edit: "edit",
  delete: "edit",
  move: "edit",
  search: "search",
  execute: "command",
  fetch: "fetch",
};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** Words the agent put in a result: a text block, or a raw output string or its `output` field. */
function outputOf(frame: AcpToolFrame): string | undefined {
  const blocks = frame.content.flatMap((item) => (item.type === "text" ? [item.text] : []));
  if (blocks.length > 0) return blocks.join("\n");
  const raw = frame.rawOutput;
  if (typeof raw === "string") return raw;
  if (isRecord(raw)) return text(raw["output"]) ?? text(raw["stdout"]);
  return undefined;
}

function exitCodeOf(frame: AcpToolFrame): number | undefined {
  const raw = frame.rawOutput;
  if (!isRecord(raw)) return undefined;
  const code = raw["exitCode"] ?? raw["exit_code"];
  return typeof code === "number" && Number.isInteger(code) ? code : undefined;
}

function diffOf(content: readonly AcpContent[], target: string): ActionDiff | undefined {
  const diffs = content.filter((item) => item.type === "diff");
  const chosen = diffs.find((item) => item.path === target) ?? diffs[0];
  return chosen?.type === "diff" ? chosen : undefined;
}

/**
 * Mirrors the agent's own actions as cards. An approved run can execute under another call id whose
 * frames never carry the diff, which only the permission request holds: the two are linked by kind
 * and target, in whichever order they arrive.
 */
export class ActionMirror {
  readonly #root: string;
  readonly #sink: MirrorSink;
  readonly #terminals: (id: string) => string | undefined;
  readonly #cards = new Map<string, ActionCard>();
  /** The kind each tool call was announced with: a later permission request may leave it out. */
  readonly #kinds = new Map<string, string>();
  /** Diffs the permission requests carried, by `tool:target`, waiting for an execution frame. */
  readonly #echoed = new Map<string, ActionDiff>();

  constructor(root: string, sink: MirrorSink, terminals: (id: string) => string | undefined) {
    this.#root = root;
    this.#sink = sink;
    this.#terminals = terminals;
  }

  /** The path as the card shows it: inside the workspace, relative to it. */
  #shown(path: string): string {
    const absolute = isAbsolute(path) ? path : resolve(this.#root, path);
    const inside = relative(this.#root, absolute);
    return inside === "" || inside.startsWith("..") ? absolute : inside.split(sep).join("/");
  }

  #toolOf(frame: AcpToolFrame, previous: ActionCard | undefined): string {
    return previous?.tool ?? TOOL_OF_KIND[frame.kind ?? ""] ?? frame.kind ?? "other";
  }

  #targetOf(frame: AcpToolFrame, tool: string): string {
    const raw = isRecord(frame.rawInput) ? frame.rawInput : {};
    if (tool === "command") return text(raw["command"]) ?? text(raw["cmd"]) ?? "";
    const path =
      frame.locations[0]?.path ??
      frame.content.find((item) => item.type === "diff")?.path ??
      text(raw["path"]) ??
      text(raw["file_path"]);
    return path === undefined ? "" : this.#shown(path);
  }

  kindOf(toolCallId: string): string | undefined {
    return this.#kinds.get(toolCallId);
  }

  /** A `tool_call` or `tool_call_update` frame of the running prompt. */
  frame(frame: AcpToolFrame): void {
    // Once announced as a command it stays one: a later update must not skip the command check.
    if (frame.kind !== undefined && this.#kinds.get(frame.toolCallId) !== "execute")
      this.#kinds.set(frame.toolCallId, frame.kind);
    const previous = this.#cards.get(frame.toolCallId);
    if (previous && previous.status !== "running") return;
    const tool = this.#toolOf(frame, previous);
    const target = this.#targetOf(frame, tool) || previous?.target || "";
    const own = diffOf(frame.content, target);
    const terminal = frame.content.find((item) => item.type === "terminal");
    // A command SyPi ran for the agent already has its own card, with its own approval.
    if (
      previous === undefined &&
      terminal?.type === "terminal" &&
      this.#terminals(terminal.terminalId) !== undefined
    )
      return;
    const status: ActionStatus =
      frame.status === "completed"
        ? "completed"
        : frame.status === "failed"
          ? "failed"
          : (previous?.status ?? "running");
    const output =
      outputOf(frame) ??
      (terminal?.type === "terminal" ? this.#terminals(terminal.terminalId) : undefined) ??
      previous?.output;
    const key = `${tool}:${target}`;
    const borrowed =
      own === undefined && previous?.diff === undefined ? this.#echoed.get(key) : undefined;
    // An echoed diff belongs to one edit: a second edit of the file must not reuse it.
    if (borrowed !== undefined) this.#echoed.delete(key);
    const diff = own ?? previous?.diff ?? borrowed;
    const exitCode = exitCodeOf(frame) ?? previous?.exitCode;
    const card: ActionCard = {
      id: frame.toolCallId,
      tool,
      target,
      title: frame.title ?? previous?.title ?? tool,
      status,
      ...(diff === undefined ? {} : { diff: { ...diff, path: this.#shown(diff.path) } }),
      ...(output === undefined ? {} : { output }),
      ...(exitCode === undefined ? {} : { exitCode }),
    };
    this.#cards.set(card.id, card);
    if (previous === undefined) this.#sink.started(card);
    if (status !== "running") this.#sink.settled(card);
  }

  /** The tool call a permission request describes: its diff is kept for the execution frame that follows or preceded it. */
  echo(frame: AcpToolFrame): void {
    const tool = this.#toolOf(frame, undefined);
    for (const item of frame.content) {
      if (item.type !== "diff") continue;
      const target = this.#shown(item.path);
      const open = [...this.#cards.values()].filter(
        (card) =>
          card.status === "running" &&
          card.tool === tool &&
          card.target === target &&
          card.diff === undefined,
      );
      // A settled card is never rewritten; its own id wins, else the newest running one.
      const waiting = open.find((card) => card.id === frame.toolCallId) ?? open.at(-1);
      if (waiting === undefined) this.#echoed.set(`${tool}:${target}`, item);
      else this.#cards.set(waiting.id, { ...waiting, diff: { ...item, path: target } });
    }
  }

  /** The message ended: whatever never reported an outcome ends with it. */
  settleAll(end: "completed" | "stopped" | "failed"): void {
    for (const card of this.#cards.values()) {
      if (card.status !== "running") continue;
      const settled: ActionCard = { ...card, status: end };
      this.#cards.set(card.id, settled);
      this.#sink.settled(settled);
    }
  }

  /** Every card, with the diffs linked so far: the message end records one result per card. */
  cards(): readonly ActionCard[] {
    return [...this.#cards.values()];
  }
}

/** A one-hunk unified diff, the same shape the managed edit tool records. */
export function unifiedDiff(diff: ActionDiff): { text: string; added: number; removed: number } {
  const before = diff.oldText === null || diff.oldText === "" ? [] : diff.oldText.split("\n");
  const after = diff.newText === "" ? [] : diff.newText.split("\n");
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix])
    prefix++;
  let oldEnd = before.length;
  let newEnd = after.length;
  while (oldEnd > prefix && newEnd > prefix && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  const removed = oldEnd - prefix;
  const added = newEnd - prefix;
  const lines = [
    `--- ${diff.path}`,
    `+++ ${diff.path}`,
    `@@ -${prefix + 1},${removed} +${prefix + 1},${added} @@`,
    ...before.slice(prefix, oldEnd).map((line) => `-${line}`),
    ...after.slice(prefix, newEnd).map((line) => `+${line}`),
  ];
  return { text: lines.join("\n"), added, removed };
}
