import type { EventHistoryIdentity } from "../../../../protocol/src/event-contract.ts";
import type { HistoryPart, HistoryRecordPart, HistoryTool } from "../../sessions/history-page.ts";
import type { ConversationScope, ConversationSegment } from "../../storage/conversation.ts";
import { rowCall } from "../round-entries.ts";
import type { PrivateRuntimeSnapshot } from "./types.ts";

type Row = PrivateRuntimeSnapshot["transcript"][number];

export interface TurnRows {
  /** The tool rows the live transcript shows for the turn. */
  readonly tools: readonly Row[];
  readonly segments: readonly ConversationSegment[];
}

/** Characters of one call's arguments, and of its output, that a page carries. */
const CALL_CHARS = 16_384;
/** Characters all calls of one page carry together, so the page fits one frame. */
const PAGE_CHARS = 131_072;
const CUT = "\n… the rest is left out of older history";

/**
 * A page's text parts, each message's last part with the tool calls that ran after it and before
 * the next message of its turn. A call that left no result stands after the turn's last message.
 */
export async function withHistoryTools(
  parts: readonly HistoryRecordPart[],
  identity: EventHistoryIdentity,
  profileId: string,
  turnRows: (scope: ConversationScope) => Promise<TurnRows>,
): Promise<HistoryPart[]> {
  const turns = new Map<string, Promise<TurnRows>>();
  let left = PAGE_CHARS;
  const bounded = (row: Row): HistoryTool => {
    const input = row.input !== undefined && row.input.length <= Math.min(CALL_CHARS, left);
    if (input) left -= row.input.length;
    const room = Math.min(CALL_CHARS, left);
    const content =
      row.content.length <= room
        ? row.content
        : `${row.content.slice(0, room).replace(/[\ud800-\udbff]$/, "")}${CUT}`;
    left -= Math.min(room, row.content.length);
    return {
      id: row.id,
      status: row.status,
      title: row.title,
      content,
      ...(row.tool === undefined ? {} : { tool: row.tool }),
      ...(input ? { input: row.input } : {}),
      ...(row.exitCode === undefined ? {} : { exitCode: row.exitCode }),
      ...(row.refused === undefined ? {} : { refused: row.refused }),
      ...(row.noResult === undefined ? {} : { noResult: row.noResult }),
      ...(row.original === undefined ? {} : { original: row.original }),
    };
  };
  const shown: HistoryPart[] = [];
  // Newest first, so the calls nearest the reader keep their text when a page runs out of room.
  for (const { record, ...part } of parts.toReversed()) {
    if (!record.last) {
      shown.push(part);
      continue;
    }
    const key = JSON.stringify([record.clientId, record.submissionId]);
    const pending =
      turns.get(key) ??
      turnRows({
        identity,
        profileId,
        clientId: record.clientId,
        submissionId: record.submissionId,
      });
    turns.set(key, pending);
    const { tools, segments } = await pending;
    const placed = new Map(
      segments.flatMap((segment) =>
        segment.kind === "tool-result" ? [[segment.effectId, BigInt(segment.sequence)]] : [],
      ),
    );
    const from = BigInt(record.sequence);
    const until = record.until === null ? undefined : BigInt(record.until);
    const mine = tools
      .map((row) => ({ row, at: placed.get(rowCall(record.submissionId, row)) }))
      .filter(({ row, at }) =>
        at === undefined
          ? // A completed call always has a result; without one it is older than the turn's kept rows.
            until === undefined && row.status !== "completed"
          : at > from && (until === undefined || at < until),
      )
      .toSorted((a, b) => {
        if (a.at === b.at) return 0;
        if (a.at === undefined) return 1;
        return b.at === undefined || a.at < b.at ? -1 : 1;
      })
      .toReversed()
      .map(({ row }) => bounded(row))
      .toReversed();
    shown.push(mine.length === 0 ? part : { ...part, tools: mine });
  }
  return shown.toReversed();
}
