/**
 * sypi-subagents/cards — lifecycle note cards in the chat transcript.
 *
 * When a subagent settles — finishes, blocks on an approval, or is merged —
 * a small bordered card is appended to the transcript. Spawns are
 * intentionally not carded: the live widget already shows them. Cards ride
 * SyPi's custom-entry seam, so they render live but never enter the model's
 * context or trigger a turn — display only.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { span, type StyledText } from "@synthryn/sypi-coding-agent/extension-ui";
import {
  card as cardBox,
  type SubagentActivityStatus,
  visibleWidth,
} from "@synthryn/sypi-coding-agent/extension-api";
import { type Fg, formatElapsed, statusColor, statusGlyph } from "./widget.ts";

type AgentStatus = SubagentActivityStatus;

/** Session-entry type carrying one lifecycle card (display-only). */
export const CARD_ENTRY = "sypi.subagents.card";

export type AgentCard =
  | {
      kind: "done";
      id: string;
      name: string;
      ok: boolean;
      elapsedMs: number;
      /** The child's captured final answer, stored in full for click expansion. */
      result?: string;
      /** Tokens the child consumed (input + output), when its stream was observed. */
      tokens?: number;
      /** Ran in an isolated worktree — the card then hints op:merge too. */
      isolated?: boolean;
    }
  | {
      kind: "canceled";
      id: string;
      name: string;
      elapsedMs: number;
      /** The child's captured final answer, stored in full for click expansion. */
      result?: string;
      /** Tokens the child consumed (input + output), when its stream was observed. */
      tokens?: number;
      /** Ran in an isolated worktree. Canceled worktrees are discarded by default. */
      isolated?: boolean;
    }
  | { kind: "blocked"; id: string; name: string; query: string }
  | { kind: "merged"; id: string; name: string; noop: boolean };

/** The card sink handed to emission points (real: `api.appendEntry(CARD_ENTRY)`). */
export type CardEmitter = (card: AgentCard) => void;

const CardSchema = Type.Union([
  Type.Object({
    kind: Type.Literal("done"),
    id: Type.String(),
    name: Type.String(),
    ok: Type.Boolean(),
    elapsedMs: Type.Number(),
    result: Type.Optional(Type.String()),
    tokens: Type.Optional(Type.Number()),
    isolated: Type.Optional(Type.Boolean()),
  }),
  Type.Object({
    kind: Type.Literal("canceled"),
    id: Type.String(),
    name: Type.String(),
    elapsedMs: Type.Number(),
    result: Type.Optional(Type.String()),
    tokens: Type.Optional(Type.Number()),
    isolated: Type.Optional(Type.Boolean()),
  }),
  Type.Object({
    kind: Type.Literal("blocked"),
    id: Type.String(),
    name: Type.String(),
    query: Type.String(),
  }),
  Type.Object({
    kind: Type.Literal("merged"),
    id: Type.String(),
    name: Type.String(),
    noop: Type.Boolean(),
  }),
]);

/** Typebox gate for card data coming back off a session file. */
export function validateCard(value: unknown): AgentCard | undefined {
  return Check(CardSchema, value) ? value : undefined;
}

/** First line of arbitrary text, trimmed. */
export function firstLine(text: string): string {
  return (text.split("\n", 1)[0] ?? "").trim();
}

/** Compact token count: `614 tok`, `8.1k tok`, `2.3M tok`. */
export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M tok`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k tok`;
  return `${tokens} tok`;
}

/** The widget status a card kind maps onto (drives glyph + theme token). */
function statusOf(card: AgentCard): AgentStatus {
  if (card.kind === "blocked") return "needs-approval";
  if (card.kind === "merged") return "done";
  if (card.kind === "canceled") return "canceled";
  return card.ok ? "done" : "failed";
}

/** The dim header tail after `subagent <name> (<id>) · `. */
function metaOf(card: AgentCard): string {
  if (card.kind === "blocked") return "needs approval";
  if (card.kind === "merged") return card.noop ? "merge no-op" : "merged";
  if (card.kind === "canceled") {
    const base = `canceled in ${formatElapsed(card.elapsedMs)}`;
    return card.tokens === undefined ? base : `${base} · ${formatTokens(card.tokens)}`;
  }
  const base = `${card.ok ? "done" : "failed"} in ${formatElapsed(card.elapsedMs)}`;
  return card.tokens === undefined ? base : `${base} · ${formatTokens(card.tokens)}`;
}

/** Split one whitespace-free token into chunks each at most `max` columns
 *  wide, so a long path/URL wraps rather than being truncated away. */
function hardChunks(token: string, max: number): string[] {
  const chunks: string[] = [];
  let chunk = "";
  for (const ch of token) {
    if (chunk !== "" && visibleWidth(chunk + ch) > max) {
      chunks.push(chunk);
      chunk = ch;
    } else {
      chunk += ch;
    }
  }
  if (chunk !== "") chunks.push(chunk);
  return chunks;
}

/** Greedy word-wrap `text` to lines at most `width` columns. Existing
 *  newlines are hard breaks; tokens wider than `width` are hard-split. */
export function wrapText(text: string, width: number): string[] {
  const max = Math.max(1, width);
  const out: string[] = [];
  for (const physical of text.split("\n")) {
    let line = "";
    for (const token of physical.split(/\s+/).filter((t) => t !== "")) {
      const pieces = visibleWidth(token) > max ? hardChunks(token, max) : [token];
      for (const piece of pieces) {
        if (line === "") line = piece;
        else if (visibleWidth(line) + 1 + visibleWidth(piece) <= max) line = `${line} ${piece}`;
        else {
          out.push(line);
          line = piece;
        }
      }
    }
    out.push(line); // keep the physical line (empty ones preserve blank rows)
  }
  return out;
}

/** The payload rows inside the frame. Blocked/merged cards are one-liners; a
 *  done/failed/canceled card shows its result's first line, or the whole wrapped
 *  answer when `expanded`. */
function bodyLines(card: AgentCard, expanded: boolean, inner: number): string[] {
  if (card.kind === "blocked") return firstLine(card.query) === "" ? [] : [firstLine(card.query)];
  if (card.kind === "merged") {
    return [
      card.noop
        ? "nothing to merge — worktree pruned"
        : "worktree changes folded into the working tree and pruned",
    ];
  }
  const result = card.result;
  if (result === undefined || result.trim() === "") return [];
  if (!expanded) return firstLine(result) === "" ? [] : [firstLine(result)];
  return wrapText(result.replace(/\s+$/, ""), inner);
}

/** Follow-up hint woven into the bottom border, for settled result cards. */
function hintOf(card: AgentCard, expanded: boolean): string | undefined {
  if (card.kind !== "done" && card.kind !== "canceled") return undefined;
  const parts: string[] = [];
  if (card.result !== undefined && card.result.trim() !== "") {
    parts.push(expanded ? "click to collapse" : "click to expand");
  }
  if (card.kind === "done" && card.isolated === true)
    parts.push(`agent op:merge ${card.id} — fold in`);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

/** One lifecycle card as rendered lines. `expanded` unfolds a settled
 *  card's full answer; lines are built to `width` but not clamped. */
export function renderCard(card: AgentCard, width: number, fg: Fg, expanded = false): string[] {
  const status = statusOf(card);
  const title: StyledText = [
    span(statusColor(status), `${statusGlyph(status)} subagent ${card.name}`),
    span("dim", ` (${card.id}) · ${metaOf(card)}`),
  ];
  const inner = Math.max(1, width - 4);
  const hint = hintOf(card, expanded);
  return cardBox({
    title,
    body: bodyLines(card, expanded, inner),
    ...(hint === undefined ? {} : { hint }),
    theme: { fg, bg: (_role, text) => text },
  })(width);
}
