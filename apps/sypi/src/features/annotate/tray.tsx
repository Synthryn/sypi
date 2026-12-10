import type { ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { Button } from "../../ui/button.tsx";
import type { Annotations, Note } from "./notes.ts";
import { Capped, LESS_ONE_CELL } from "../../ui/rounded.tsx";

const NONE: readonly Note[] = [];

/** The `composer.attachments.annotate` slot: the count of notes for the next prompt and a row each, removable. */
export function NoteTray({
  client,
  annotations,
}: {
  readonly client: ClientStore;
  readonly annotations: Annotations;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const sessionId = useStore(client, (state) => state.activeSessionId) ?? "";
  const notes = useStore(annotations.notes, (all) => all[sessionId]) ?? NONE;
  const ui = config.annotate;
  if (!ui.enabled || notes.length === 0) return null;
  const { gap } = theme.spacing[config.density];
  return (
    <div className={`flex flex-col ${gap}`}>
      <span className="text-subtle">{fill(ui.tray, { count: notes.length })}</span>
      {notes.map((n) => (
        <Capped
          key={n.id}
          fill="bg-surface"
          radius="rounded-control"
          pad="px-1"
          capPad={LESS_ONE_CELL["px-1"] ?? "px-0"}
          className={`flex flex-row items-center ${gap}`}
        >
          <span className="flex-1 min-w-0 truncate text-subtle">
            {fill(ui.chip, {
              source: n.source,
              note: n.note.replaceAll("\n", " "),
            })}
          </span>
          <Button
            label={ui.remove}
            variant="quiet"
            size="compact"
            iconOnly={false}
            className="text-accent shrink-0"
            onPress={() => annotations.remove(sessionId, n.id)}
          />
        </Capped>
      ))}
    </div>
  );
}
