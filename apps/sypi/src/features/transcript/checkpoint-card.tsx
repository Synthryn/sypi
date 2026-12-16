import type { ReactElement } from "react";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import type { MessageEntity } from "../../state/entities.ts";
import { selectMessage, selectMessageIds, selectToolCall } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Badge } from "../../ui/badge.tsx";
import { Icon } from "../../ui/icon.tsx";
import { Rounded } from "../../ui/rounded.tsx";
import { useGraphics } from "../../shell/graphics.tsx";
import { gap, px } from "../../ui/space.ts";
import { cardKind, filePathOf, parseCall } from "../tool-cards/model.ts";

/** The files a reply's finished edits and writes changed. */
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
export function checkpointsBefore(s: ClientState, ids: readonly string[]): number {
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

/** After a reply that changed files: the checkpoint those changes are saved under. */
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
  const graphics = useGraphics();
  const found = useCheckpoint(client, group, messageId);
  if (!t.checkpointCard || found === undefined) return null;
  const detail = t.checkpointDetail
    .replace("{turn}", String(found.turn))
    .replace("{files}", `${found.files} ${found.files === 1 ? "file" : "files"}`);
  return (
    <Rounded
      fill="bg-surface"
      radius="rounded-card"
      {...(graphics ? {} : { outline: "border-hair" })}
      frame={graphics ? "ring-1 ring-hair" : ""}
      pad=""
      cellPad=""
      className={`flex flex-col w-full ${theme.typography.chrome}`}
    >
      <div
        data-testid={`checkpoint-${messageId}`}
        className={`flex flex-row items-center pt-[0.5rem] ${px(1)} ${gap(1)}`}
      >
        <Icon name="clock" className="text-subtle" />
        <span className={`${theme.typography.strong} text-ink`}>{t.checkpointTitle}</span>
        <span className="text-subtle flex-1 min-w-0 truncate">{detail}</span>
        <Badge tone="success">{t.checkpointSaved}</Badge>
      </div>
      <div className="flex flex-col rounded-b-card ring-1 ring-hair border-t border-hair">
        <div className={`flex flex-row items-center ${px(1)}`}>
          <span className="text-subtle">{t.checkpointNote}</span>
        </div>
      </div>
    </Rounded>
  );
}
