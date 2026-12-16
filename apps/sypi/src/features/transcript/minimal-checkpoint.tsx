import type { ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useCheckpoint } from "./checkpoint-card.tsx";

/** After a reply that changed files: a ruled `Checkpoints` heading, the saved badge, the turn and the note, as plain rows. */
export function MinimalCheckpoint({
  client,
  messageId,
  followers,
}: {
  readonly client: ClientStore;
  readonly messageId: string;
  readonly followers: readonly string[];
}): ReactElement | null {
  const { config } = useEnvironment();
  const t = config.turns;
  const found = useCheckpoint(client, [messageId, ...followers]);
  if (!t.checkpointCard || found === undefined) return null;
  const detail = t.checkpointDetail
    .replace("{turn}", String(found.turn))
    .replace("{files}", `${found.files} ${found.files === 1 ? "file" : "files"}`);
  return (
    <div data-testid={`checkpoint-${messageId}`} className="flex flex-col pt-4">
      <div className="-mx-col-2 flex flex-row whitespace-pre text-subtle">
        <span>{"\u2500\u2500 "}</span>
        <span className="text-info">{`\u25c7 ${t.checkpointRule} `}</span>
        <span className="flex-1 min-w-0 overflow-hidden">{"\u2500".repeat(400)}</span>
      </div>
      <span className="text-success">{`[${t.checkpointSaved}]`}</span>
      <span className="text-subtle">{detail}</span>
      <span className="pt-4 text-subtle">{t.checkpointNote}</span>
    </div>
  );
}
