import type { ReactElement } from "react";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import type { MessageEntity } from "../../state/entities.ts";
import { selectMessage, selectMessageIds, selectToolCall } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Badge } from "../../ui/badge.tsx";
import { Icon } from "../../ui/icon.tsx";
import { gap, px } from "../../ui/space.ts";
import { cardKind, filePathOf, parseCall } from "../tool-cards/model.ts";

export function filesChangedBy(s: ClientState, ...messages: readonly MessageEntity[]): number {
  const files = new Set<string>();
  for (const id of messages.flatMap((message) => message.toolCallIds)) {
    const call = selectToolCall(s, id);
    if (call === undefined || call.status !== "done" || call.refused === true) continue;
    const kind = cardKind(call);
    if (kind !== "edit" && kind !== "write") continue;
    files.add(filePathOf(kind, parseCall(call.name, call.input)) || id);
  }
  return files.size;
}

/** How many earlier turns among these messages changed files (a prompt that was stopped or answered in text earns no checkpoint). */
function checkpointsBefore(s: ClientState, ids: readonly string[]): number {
  let count = 0;
  let files = 0;
  for (const id of ids) {
    const message = selectMessage(s, id);
    if (message?.role === "user") {
      if (files > 0) count += 1;
      files = 0;
    } else if (message?.role === "assistant") files += filesChangedBy(s, message);
  }
  return count;
}

/**
 * The checkpoint a group of consecutive replies (one turn) earns: its number among the session's checkpoints and
 * the distinct files all its finished edits changed. With `at`, only the reply holding the group's last
 * edit gets it, so a turn draws one card, right after its last edit.
 */
export function useCheckpoint(
  client: ClientStore,
  group: readonly string[],
  at?: string,
): { readonly turn: number; readonly files: number } | undefined {
  const key = useStore(client, (s) => {
    const head = selectMessage(s, group[0] ?? "");
    if (head === undefined || head.role !== "assistant") return "";
    const parts = group.map((id) => selectMessage(s, id)).filter((part) => part !== undefined);
    const files = filesChangedBy(s, ...parts);
    if (files === 0) return "";
    if (at !== undefined) {
      const last = parts.findLast((part) => filesChangedBy(s, part) > 0);
      if (last?.id !== at) return "";
    }
    const ids = selectMessageIds(s, head.sessionId);
    return `${checkpointsBefore(s, ids.slice(0, ids.indexOf(head.id))) + 1}:${files}`;
  });
  if (key === "") return undefined;
  const [turn, files] = key.split(":").map(Number);
  return { turn: turn ?? 1, files: files ?? 0 };
}

export const checkpointDetail = (
  template: string,
  { turn, files }: { readonly turn: number; readonly files: number },
): string =>
  template
    .replace("{turn}", String(turn))
    .replace("{files}", `${files} ${files === 1 ? "file" : "files"}`);

export function CheckpointCard({
  client,
  messageId,
  group,
}: {
  readonly client: ClientStore;
  readonly messageId: string;
  /** The turn's consecutive replies, in order; the card belongs to the one with the last edit. */
  readonly group: readonly string[];
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const t = config.turns;
  const found = useCheckpoint(client, group, messageId);
  if (!t.checkpointCard || found === undefined) return null;
  const detail = checkpointDetail(t.checkpointDetail, found);
  return (
    <div
      className={`flex flex-col w-full bg-surface rounded-card cell:border cell:border-hair pixel:ring-1 pixel:ring-hair ${theme.typography.chrome}`}
    >
      <div
        data-testid={`checkpoint-${messageId}`}
        className={`flex flex-row items-center pixel:pt-[0.5rem] ${px(1)} ${gap(1)}`}
      >
        <Icon name="clock" className="text-subtle" />
        <span className={`${theme.typography.strong} text-ink`}>{t.checkpointTitle}</span>
        <span className="text-subtle flex-1 min-w-0 truncate">{detail}</span>
        <Badge tone="success">{t.checkpointSaved}</Badge>
      </div>
      <div className="flex flex-col rounded-b-card border-t border-hair">
        <div className={`flex flex-row items-center ${px(1)}`}>
          {/* Word by word: the engine would break a command after its slash. */}
          <div className="flex flex-row flex-wrap gap-x-1 text-subtle">
            {t.checkpointNote.split(" ").map((word, at) => (
              <span key={at} className="whitespace-nowrap">
                {word}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
