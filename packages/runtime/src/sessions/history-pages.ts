import { randomUUID } from "node:crypto";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import type { PrivateJournal } from "../storage/journal.ts";
import type {
  HistoryPart,
  HistoryPosition,
  HistoryRecordPart,
  SessionHistoryPage,
} from "./history-page.ts";

/** Opaque, runtime-lifetime cursors retain positions, never message bodies. */
export class SessionHistoryPages {
  private readonly positions = new Map<
    string,
    { scope: string; before: HistoryPosition; limit: number }
  >();

  async read(
    journal: PrivateJournal,
    identity: EventHistoryIdentity,
    profileId: string,
    owner: string,
    cursor: string | undefined,
    limit: number,
    beforeMessageId: string | undefined,
    describe: (parts: readonly HistoryRecordPart[]) => Promise<readonly HistoryPart[]>,
  ): Promise<SessionHistoryPage> {
    const scope = JSON.stringify([identity, profileId, owner]);
    const position = cursor === undefined ? undefined : this.positions.get(cursor);
    if (cursor !== undefined && (!position || position.scope !== scope || position.limit !== limit))
      throw new Error("history cursor unavailable");
    const page = await journal.pageConversationHistory(
      identity,
      profileId,
      position?.before ?? null,
      limit,
      beforeMessageId,
    );
    const entries = await describe(page.entries);
    const remember = (before: HistoryPosition) => {
      for (const [key, known] of this.positions)
        if (
          known.scope === scope &&
          known.limit === limit &&
          known.before.sequence === before.sequence &&
          known.before.end === before.end
        )
          return key;
      const key = randomUUID();
      this.positions.set(key, { scope, before, limit });
      const oldest = this.positions.keys().next().value;
      if (this.positions.size > 256 && oldest !== undefined) this.positions.delete(oldest);
      return key;
    };
    return {
      identity,
      profileId,
      entries,
      cursor: cursor ?? remember(page.from),
      nextCursor: page.before === null ? null : remember(page.before),
    };
  }
}
