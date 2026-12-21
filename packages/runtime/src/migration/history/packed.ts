import type { PackedRecord, PackedSubmission } from "../../storage/session-pack.ts";
import type { ToolCard } from "../../storage/conversation.ts";
import type { ImportedNode, ImportedSession } from "./model.ts";

const PROVIDER = "imported";
const MAX_TEXT = 60_000;

/** The nodes on the branch that ends at the last record, oldest first (a cycle ends the walk). */
function activeBranch(nodes: readonly ImportedNode[]): readonly ImportedNode[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const path: ImportedNode[] = [];
  const seen = new Set<string>();
  for (
    let node = nodes.at(-1);
    node !== undefined && !seen.has(node.id);
    node = node.parentId === null ? undefined : byId.get(node.parentId)
  ) {
    seen.add(node.id);
    path.push(node);
  }
  return path.toReversed();
}

const clip = (text: string): string =>
  text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;

/**
 * A foreign session as stored turns: each user message opens a turn that holds the replies and
 * the tool results recorded after it. Only the branch ending at the last record is kept. Nothing
 * runs: a tool result keeps the card its call showed, and a call without a recorded result is
 * written into the reply as unanswered text, never as a result.
 */
export function toPackedSubmissions(session: ImportedSession): readonly PackedSubmission[] {
  const calls = new Map<string, { name: string; input: string }>();
  const resolved = new Set<string>();
  for (const node of session.nodes)
    for (const part of node.parts) {
      if (part.kind === "tool-call") calls.set(part.callId, { name: part.name, input: part.input });
      if (part.kind === "tool-result") resolved.add(part.callId);
    }
  const turns: { records: PackedRecord[] }[] = [];
  const open = (): (typeof turns)[number] => {
    let turn = turns.at(-1);
    if (turn === undefined) {
      turn = { records: [] };
      turns.push(turn);
    }
    return turn;
  };
  let serial = 0;
  for (const node of activeBranch(session.nodes)) {
    if (node.role === "user") {
      const text = node.parts
        .flatMap((part) => (part.kind === "text" ? [part.text] : []))
        .join("\n");
      if (text === "") continue;
      turns.push({
        records: [
          {
            recordId: "user",
            kind: "user-message",
            effectId: null,
            contentJson: JSON.stringify({ text: clip(text) }),
            providerId: null,
            opaqueJson: null,
          },
        ],
      });
      continue;
    }
    const turn = open();
    if (node.role === "tool-result") {
      for (const part of node.parts) {
        if (part.kind !== "tool-result") continue;
        const call = calls.get(part.callId);
        const card: ToolCard = {
          status: part.status === "error" ? "failed" : "completed",
          content: clip(part.text),
          ...(call === undefined ? {} : { tool: call.name, input: call.input }),
        };
        turn.records.push({
          recordId: `result-${++serial}`,
          kind: "tool-result",
          effectId: part.callId.slice(0, 256),
          contentJson: JSON.stringify({ text: card.content }),
          providerId: PROVIDER,
          opaqueJson: JSON.stringify(card),
        });
      }
      continue;
    }
    const lines: string[] = [];
    for (const part of node.parts) {
      if (part.kind === "text") lines.push(part.text);
      else if (part.kind === "tool-call" && !resolved.has(part.callId))
        lines.push(`[tool call without a recorded result: ${part.name} ${part.input}]`);
    }
    const text = lines.join("\n");
    if (text !== "")
      turn.records.push({
        recordId: `reply-${++serial}`,
        kind: "assistant-message",
        effectId: null,
        contentJson: JSON.stringify({
          text: clip(node.role === "system" ? `[note] ${text}` : text),
        }),
        providerId: PROVIDER,
        opaqueJson: null,
      });
  }
  return turns.filter((turn) => turn.records.length > 0);
}
