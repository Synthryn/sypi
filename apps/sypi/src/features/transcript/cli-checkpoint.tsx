import { useEnvironment } from "../../theme/context.tsx";
import { asciiSafe } from "../tool-cards/card.tsx";
import { useCheckpoint } from "./checkpoint-card.tsx";
import type { ZenCheckpoint } from "./zen-checkpoint.tsx";

/** After a reply that changed files, in the minimal interface: one marked line, the badge, the turn and the short note. */
export const CliCheckpoint: typeof ZenCheckpoint = ({ client, messageId, followers }) => {
  const { config } = useEnvironment();
  const t = config.turns;
  const found = useCheckpoint(client, [messageId, ...followers]);
  if (!t.checkpointCard || found === undefined) return null;
  const detail = t.checkpointDetail
    .replace("{turn}", String(found.turn))
    .replace("{files}", `${found.files} ${found.files === 1 ? "file" : "files"}`);
  const sep = asciiSafe(config.appearance.ascii, "\u00b7", "|");
  return (
    <div data-testid={`checkpoint-${messageId}`} className="flex flex-row gap-1 pt-4">
      <span className="text-success">{asciiSafe(config.appearance.ascii, "\u25c7", "*")}</span>
      <span className="text-subtle">{`${t.checkpointSaved} ${sep} ${detail} ${t.checkpointCliNote}`}</span>
    </div>
  );
};
