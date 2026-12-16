import type { ReactElement } from "react";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import type { MessageEntity } from "../../state/entities.ts";
import { selectMessage, selectMessageIds, selectToolCall } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Badge } from "../../ui/badge.tsx";
import { Icon } from "../../ui/icon.tsx";
import { Rounded } from "../../ui/rounded.tsx";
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

/** The files a reply's finished edits and writes changed, and its turn's number in the session. */
export function useCheckpoint(
  client: ClientStore,
  messageId: string,
  followers: readonly string[] = [],
): { readonly turn: number; readonly files: number } | undefined {
  const key = useStore(client, (s) => {
    const message = selectMessage(s, messageId);
    if (message === undefined || message.role !== "assistant") return "";
    const parts = [message, ...followers.map((id) => selectMessage(s, id))].filter(
      (part) => part !== undefined,
    );
    const files = filesChangedBy(s, ...parts);
    if (files === 0) return "";
    const ids = selectMessageIds(s, message.sessionId);
    const turn = ids
      .slice(0, ids.indexOf(messageId) + 1)
      .filter((id) => selectMessage(s, id)?.role === "user").length;
    return `${Math.max(1, turn)}:${files}`;
  });
  if (key === "") return undefined;
  const [turn, files] = key.split(":").map(Number);
  return { turn: turn ?? 1, files: files ?? 0 };
}

/** After a reply that changed files: the checkpoint those changes are saved under. */
export function CheckpointCard({
  client,
  messageId,
}: {
  readonly client: ClientStore;
  readonly messageId: string;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const t = config.turns;
  const found = useCheckpoint(client, messageId);
  if (!t.checkpointCard || found === undefined) return null;
  const detail = t.checkpointDetail
    .replace("{turn}", String(found.turn))
    .replace("{files}", `${found.files} ${found.files === 1 ? "file" : "files"}`);
  return (
    <Rounded
      fill="bg-surface"
      radius="rounded-card"
      outline="border-hair"
      pad=""
      cellPad=""
      className={`flex flex-col w-full ${theme.typography.chrome}`}
    >
      <div
        data-testid={`checkpoint-${messageId}`}
        className={`flex flex-row items-center ${px(2)} ${gap(1)}`}
      >
        <Icon name="clock" className="text-subtle" />
        <span className={`${theme.typography.strong} text-ink`}>{t.checkpointTitle}</span>
        <span className="text-subtle flex-1 min-w-0 truncate">{detail}</span>
        <Badge tone="success">{t.checkpointSaved}</Badge>
      </div>
      <div aria-hidden="true" className="w-full border-t border-hair" />
      <div className={`flex flex-row items-center ${px(2)}`}>
        <span className="text-subtle">{t.checkpointNote}</span>
      </div>
    </Rounded>
  );
}
