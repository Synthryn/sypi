import type { ReactElement } from "react";
import { useAction, type UIActionHandler } from "@sytui/react";
import { useActionFreshness } from "./action-freshness.ts";

/**
 * Owns one command handler for exactly the lifetime this element is mounted. A dispatch that
 * arrives after the element unmounts (a late key or click from an older frame) is refused, and
 * so is one the host no longer considers fresh. Give each instance its own command id, such as
 * one per list row or search epoch.
 */
export function OwnedAction({
  commandId,
  handler,
}: {
  readonly commandId: string;
  readonly handler: UIActionHandler;
}): null {
  const { isFresh } = useActionFreshness();
  useAction(commandId, (context) => (isFresh() ? handler(context) : undefined));
  return null;
}

/** Owns each listed command whose handler exists, one `OwnedAction` per command id. */
export function OwnedActions({
  commands,
  handlers,
}: {
  readonly commands: Iterable<string>;
  readonly handlers: Readonly<Record<string, UIActionHandler | undefined>>;
}): ReactElement {
  return (
    <>
      {Array.from(new Set(commands), (commandId) => {
        const handler = handlers[commandId];
        return handler ? (
          <OwnedAction key={commandId} commandId={commandId} handler={handler} />
        ) : null;
      })}
    </>
  );
}
