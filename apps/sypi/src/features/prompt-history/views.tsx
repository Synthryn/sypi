import { useState, type ReactElement } from "react";
import { buildCatalog } from "../../actions/catalog.ts";
import { formatChord } from "../../actions/chord-text.ts";
import { selectSessionUi } from "../../state/selectors.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button, IconButton } from "../../ui/button.tsx";
import { MESSAGE_EDIT, MESSAGE_EDIT_CANCEL } from "./ids.ts";
import { fill } from "../../text/template.ts";

/** The line above the composer while a past message is being edited, with a Cancel button. */
export function EditBanner({ client }: { readonly client: ClientStore }): ReactElement | null {
  const { config, actions } = useEnvironment();
  const ui = config.promptHistory;
  const sessionId = useStore(client, (s) => s.activeSessionId) ?? "";
  const editing = useStore(client, (s) => selectSessionUi(s, sessionId).editing);
  if (editing === undefined) return null;
  const send = buildCatalog(actions.list(), config.actions).actions.find(
    (a) => a.id === "session.send",
  )?.keys[0];
  return (
    <div className="flex flex-row items-center gap-2 text-subtle bg-surface rounded-control px-2">
      <span className="flex-1 overflow-hidden whitespace-nowrap text-ellipsis">
        {fill(ui.editBanner, {
          n: editing.number,
          send: formatChord(send ?? "enter"),
          cancel: ui.cancelKey === "" ? ui.cancelLabel : formatChord(ui.cancelKey),
        })}
      </span>
      <Button
        label={ui.cancelLabel}
        size="compact"
        variant="secondary"
        iconOnly={false}
        testId="message-edit-cancel"
        onPress={() => void actions.run(MESSAGE_EDIT_CANCEL)}
      />
    </div>
  );
}

/** The Edit button under one of your messages; `editButton` decides which messages carry it. */
export function EditButton({
  client,
  messageId,
}: {
  readonly client: ClientStore;
  readonly messageId: string;
}): ReactElement | null {
  const { theme, config, actions } = useEnvironment();
  const ui = config.promptHistory;
  const [named, setNamed] = useState(false);
  const shown = useStore(client, (state) => {
    const sessionId = state.entities.messages[messageId]?.sessionId ?? "";
    const ids = state.entities.sessions[sessionId]?.messageIds ?? [];
    const last = ids.findLast((id) => state.entities.messages[id]?.role === "user");
    return messageId.startsWith("user-") && (ui.editButton === "always" || last === messageId);
  });
  if (!shown || ui.editButton === "off") return null;
  return (
    <div
      className="flex flex-row items-center gap-col-1"
      onHoverStart={() => setNamed(true)}
      onHoverEnd={() => setNamed(false)}
    >
      {/* Named beside it like the other message actions: an icon alone does not say what it does. */}
      {named && <span className={`${theme.typography.chrome} text-subtle`}>{ui.editLabel}</span>}
      <IconButton
        icon="edit"
        label={ui.editLabel}
        variant="quiet"
        onFocus={() => setNamed(true)}
        onBlur={() => setNamed(false)}
        onPress={() => void actions.run(MESSAGE_EDIT, messageId)}
      />
    </div>
  );
}
