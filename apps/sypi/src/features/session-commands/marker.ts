import type { SypiConfig } from "../../config/schema.ts";
import type { RuntimeEntry } from "../../runtime/adapter.ts";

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
