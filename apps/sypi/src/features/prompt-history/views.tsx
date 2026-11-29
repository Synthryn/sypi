import type { ReactElement } from "react";
import { buildCatalog } from "../../actions/catalog.ts";
import { selectSessionUi } from "../../state/selectors.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../session-commands/model.ts";
import { IconButton } from "../../ui/button.tsx";
import { MESSAGE_EDIT, MESSAGE_EDIT_CANCEL } from "./ids.ts";
import { keyName } from "./model.ts";

/** The line above the composer while a past message is being edited, with a Cancel button. */
export function EditBanner({ client }: { readonly client: ClientStore }): ReactElement | null {
  const { config, theme, actions } = useEnvironment();
  const ui = config.promptHistory;
  const sessionId = useStore(client, (s) => s.activeSessionId) ?? "";
  const editing = useStore(client, (s) => selectSessionUi(s, sessionId).editing);
  if (editing === undefined) return null;
  const send = buildCatalog(actions.list(), config.actions).actions.find(
    (a) => a.id === "session.send",
  )?.keys[0];
  return (
    <div
      className={`flex flex-row items-center gap-2 px-2 bg-surface text-subtle ${theme.radius.control}`}
    >
      <span className="flex-1 overflow-hidden whitespace-nowrap text-ellipsis">
        {fill(ui.editBanner, {
          n: editing.number,
          send: keyName(send ?? "enter"),
          cancel: ui.cancelKey === "" ? ui.cancelLabel : keyName(ui.cancelKey),
        })}
      </span>
      <button
        className={`px-2 bg-raised text-ink ${theme.radius.control}`}
        onClick={() => void actions.run(MESSAGE_EDIT_CANCEL)}
      >
        {ui.cancelLabel}
      </button>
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
  const { config, actions } = useEnvironment();
  const ui = config.promptHistory;
  const shown = useStore(client, (state) => {
    const sessionId = state.entities.messages[messageId]?.sessionId ?? "";
    const ids = state.entities.sessions[sessionId]?.messageIds ?? [];
    const last = ids.findLast((id) => state.entities.messages[id]?.role === "user");
    return messageId.startsWith("user-") && (ui.editButton === "always" || last === messageId);
  });
  if (!shown || ui.editButton === "off") return null;
  return (
    <div className="flex flex-row justify-end">
      <IconButton
        icon="edit"
        label={ui.editLabel}
        variant="quiet"
        size="compact"
        onPress={() => void actions.run(MESSAGE_EDIT, messageId)}
      />
    </div>
  );
}
