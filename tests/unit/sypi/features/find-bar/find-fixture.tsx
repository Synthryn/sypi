import type { HistoryControl, HistoryPage } from "../../../../../apps/sypi/src/runtime/control.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { mountFeature } from "../testing.tsx";
import { createTranscriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { findBarFeature } from "../../../../../apps/sypi/src/features/find-bar/index.tsx";

export const S = "s1";
let seq = 0;
export const live = (id: string, text: string): UiEvent[] => [
  { sessionId: S, seq: ++seq, type: "message.started", messageId: id, role: "assistant" },
  { sessionId: S, seq: ++seq, type: "block.delta", messageId: id, blockId: `${id}-b`, text },
];

/** A saved conversation served newest page first, like the runtime does. */
export class StoredHistory implements HistoryControl {
  calls = 0;
  readonly total: number;
  constructor(total: number) {
    this.total = total;
  }
  owner = (): string | undefined => "owner-1";
  page(cursor: string | undefined, limit: number): Promise<HistoryPage> {
    this.calls++;
    const index = cursor === undefined ? 0 : Number(cursor.slice(1));
    const newest = this.total - index * limit;
    const oldest = Math.max(0, newest - limit);
    return Promise.resolve({
      cursor: cursor ?? "p0",
      next: oldest === 0 ? null : `p${index + 1}`,
      entries: Array.from({ length: newest - oldest }, (_, at) => ({
        id: `saved-${oldest + at}`,
        role: "assistant" as const,
        text: `saved message ${oldest + at}`,
      })),
    });
  }
}

/** The transcript and the find bar over a session with `liveCount` messages and `history` behind them. */
export async function mountFind(history: StoredHistory, liveCount: number, settings = {}) {
  const feature: Feature = {
    id: "transcript-and-find",
    install(context) {
      const undo = [
        createTranscriptFeature({ runtime: () => ({ history }) }).install(context),
        findBarFeature.install(context),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
      };
    },
  };
  const t = await mountFeature(feature, ["transcript"], {
    settings: { transcript: { groupReplies: false }, ...settings },
  });
  t.client.switchSession(S);
  t.client.push(
    ...Array.from({ length: liveCount }, (_, i) => live(`live-${i}`, `live ${i}`)).flat(),
  );
  t.client.flush();
  await t.settle();
  return t;
}
