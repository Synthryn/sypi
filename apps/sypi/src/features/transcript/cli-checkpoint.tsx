import type { ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { asciiSafe } from "../tool-cards/card.tsx";
import { checkpointDetail, useCheckpoint } from "./checkpoint-card.tsx";

export const CliCheckpoint = ({
  client,
  messageId,
  followers,
}: {
  readonly client: ClientStore;
  readonly messageId: string;
  readonly followers: readonly string[];
}): ReactElement | null => {
  const { config } = useEnvironment();
  const t = config.turns;
  const found = useCheckpoint(client, [messageId, ...followers]);
  if (!t.checkpointCard || found === undefined) return null;
  const detail = checkpointDetail(t.checkpointDetail, found);
  const sep = asciiSafe(config.appearance.ascii, "\u00b7", "|");
  return (
    <div data-testid={`checkpoint-${messageId}`} className="flex flex-row gap-1 pt-4">
      <span className="text-success">{asciiSafe(config.appearance.ascii, "\u25c7", "*")}</span>
      <span className="text-subtle">{`${t.checkpointSaved} ${sep} ${detail} ${t.checkpointCliNote}`}</span>
    </div>
  );
};
