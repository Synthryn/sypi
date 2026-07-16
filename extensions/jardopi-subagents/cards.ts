/**
 * jardopi-subagents/cards — lifecycle note cards in the chat transcript (T-136).
 *
 * When a subagent is spawned / finishes / blocks on an approval / is merged, a
 * small bordered card is appended to the transcript so the HUMAN sees the
 * lifecycle without digging through tool results. Cards ride Pi's custom-entry
 * seam (`pi.appendEntry` + `pi.registerEntryRenderer`): entries render live in
 * interactive mode (`entry_appended` → `addCustomEntryToChat`) and are ignored
 * by `buildSessionContext`, so a card never enters the model's context and
 * never triggers a turn — display only.
 *
 * Pure rendering: the same rounded, dim-bordered full-width frame as the T-134
 * tool cards (L1 forbids importing jardopi-tools, so the geometry is mirrored
 * here), theme tokens via an injected `fg`, and the Nerd Font status glyphs
 * shared with the widget. Card data read back from a session file on reload is
 * external input, so it re-enters through a Typebox gate.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { truncateToWidth, visibleWidth } from "../../core/index.ts";
import type { AgentStatus } from "./manager.ts";
import { type Fg, formatElapsed, statusColor, statusGlyph } from "./widget.ts";

/** Session-entry type carrying one lifecycle card (display-only, T-136). */
export const CARD_ENTRY = "jardopi.subagents.card";

export type AgentCard =
  | { kind: "spawned"; id: string; name: string; task: string }
  | {
      kind: "done";
      id: string;
      name: string;
      ok: boolean;
      elapsedMs: number;
      /** First line of the child's captured final answer (T-130). */
      result?: string;
      /** Tokens the child consumed (input + output), when its stream was observed. */
      tokens?: number;
      /** Ran in an isolated worktree — the card then hints op:merge too. */
      isolated?: boolean;
    }
  | { kind: "blocked"; id: string; name: string; query: string }
  | { kind: "merged"; id: string; name: string; noop: boolean };

/** The card sink handed to emission points (real: `pi.appendEntry(CARD_ENTRY)`). */
export type CardEmitter = (card: AgentCard) => void;

const CardSchema = Type.Union([
  Type.Object({
    kind: Type.Literal("spawned"),
    id: Type.String(),
    name: Type.String(),
    task: Type.String(),
  }),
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
  if (card.kind === "spawned") return "running";
  if (card.kind === "blocked") return "needs-approval";
  if (card.kind === "merged") return "done";
  return card.ok ? "done" : "failed";
}

/** The dim header tail after `subagent <name> (<id>) · `. */
function metaOf(card: AgentCard): string {
  if (card.kind === "spawned") return "spawned";
  if (card.kind === "blocked") return "needs approval";
  if (card.kind === "merged") return card.noop ? "merge no-op" : "merged";
  const base = `${card.ok ? "done" : "failed"} in ${formatElapsed(card.elapsedMs)}`;
  return card.tokens === undefined ? base : `${base} · ${formatTokens(card.tokens)}`;
}

/** The one payload row inside the frame, or undefined for a header-only card. */
function bodyOf(card: AgentCard): string | undefined {
  let text: string;
  if (card.kind === "spawned") text = firstLine(card.task);
  else if (card.kind === "blocked") text = firstLine(card.query);
  else if (card.kind === "merged") {
    text = card.noop
      ? "nothing to merge — worktree pruned"
      : "worktree changes folded into the working tree and pruned";
  } else text = card.result === undefined ? "" : firstLine(card.result);
  return text === "" ? undefined : text;
}

/** Follow-up ops hint woven into the bottom border, where one applies. */
function hintOf(card: AgentCard): string | undefined {
  if (card.kind === "spawned") return `agent op:status ${card.id} — progress`;
  if (card.kind !== "done") return undefined;
  const status = `agent op:status ${card.id} — full answer`;
  return card.isolated === true ? `${status} · op:merge ${card.id} — fold in` : status;
}

/**
 * Rounded dim-bordered frame, every line exactly `width` columns (the T-134
 * card geometry): header in the top border, optional hint in the bottom one —
 * the hint drops and the header/body truncate when width runs out, so a
 * border can never wrap.
 */
function frame(
  header: string,
  body: readonly string[],
  hint: string | undefined,
  width: number,
  fg: Fg,
): string[] {
  const shownHeader = truncateToWidth(header, Math.max(1, width - 6), "…");
  const topFill = Math.max(0, width - 5 - visibleWidth(shownHeader));
  const lines = [`${fg("dim", "╭─ ")}${shownHeader} ${fg("dim", `${"─".repeat(topFill)}╮`)}`];
  const inner = Math.max(1, width - 4);
  for (const raw of body) {
    const shown = visibleWidth(raw) <= inner ? raw : truncateToWidth(raw, inner, "…");
    const pad = " ".repeat(Math.max(0, inner - visibleWidth(shown)));
    lines.push(`${fg("dim", "│ ")}${shown}${pad}${fg("dim", " │")}`);
  }
  if (hint !== undefined && visibleWidth(hint) <= width - 6) {
    lines.push(fg("dim", `╰─ ${hint} ${"─".repeat(Math.max(0, width - 5 - visibleWidth(hint)))}╯`));
  } else {
    lines.push(fg("dim", `╰${"─".repeat(Math.max(0, width - 2))}╯`));
  }
  return lines;
}

/**
 * One lifecycle card as rendered lines: status glyph + name in the status's
 * theme token, meta dim, payload plain, borders dim. Lines are built to
 * `width` but NOT clamped here — the caller funnels through core `clampLines`
 * with the live terminal width (the repo invariant for custom components).
 */
export function renderCard(card: AgentCard, width: number, fg: Fg): string[] {
  const status = statusOf(card);
  const header =
    fg(statusColor(status), `${statusGlyph(status)} subagent ${card.name}`) +
    fg("dim", ` (${card.id}) · ${metaOf(card)}`);
  const body = bodyOf(card);
  return frame(header, body === undefined ? [] : [body], hintOf(card), width, fg);
}
