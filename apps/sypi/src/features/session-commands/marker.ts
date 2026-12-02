import type { SypiConfig } from "../../config/schema.ts";
import type { RuntimeEntry } from "../../runtime/adapter.ts";
import type { ContextView } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { UiEvent } from "../../state/events.ts";

const fill = (template: string, count: number): string =>
  template.replace("{count}", String(count));

const firstLines = (text: string, max: number): string => {
  const lines = text.trim().split("\n");
  return lines.length <= max ? lines.join("\n") : `${lines.slice(0, max).join("\n")}\n\u2026`;
};

/** The transcript block of a finished compaction, in the user's words (`session.compact*` settings). */
export function compactionText(
  settings: SypiConfig["session"],
  replaced: number,
  summary: string,
): string {
  const head = fill(settings.compactMarker, replaced);
  return settings.compactShowSummary
    ? `${head}\n\n${firstLines(summary, settings.compactMaxSummaryLines)}`
    : head;
}

/** What a runtime-supplied system line says: a compaction marker in the user's words, else its own text. */
export function systemEntryText(settings: SypiConfig["session"], entry: RuntimeEntry): string {
  return entry.title === "compaction"
    ? compactionText(settings, entry.replaced ?? 0, entry.content)
    : entry.content;
}

/** Adds the transcript block for a committed compaction; the runtime's own transcript may already carry it. */
export function markCompaction(
  client: ClientStore,
  settings: SypiConfig["session"],
  view: ContextView,
): void {
  const sessionId = client.get().activeSessionId;
  if (sessionId === undefined || view.summary === undefined) return;
  const body = compactionText(settings, view.replaced ?? 0, view.summary);
  // Queued runtime events must land first so the cursor is current.
  client.flush();
  const cursor = client.get().entities.sessions[sessionId]?.cursor ?? 0;
  const messageId = `compaction-${view.requestId}`;
  if (client.get().entities.messages[messageId] !== undefined) return;
  const events: UiEvent[] = [
    { type: "message.started", sessionId, seq: cursor + 1, messageId, role: "system" },
    {
      type: "block.delta",
      sessionId,
      seq: cursor + 2,
      messageId,
      blockId: `${messageId}:text`,
      kind: "text",
      text: body,
    },
  ];
  client.push(...events);
}
