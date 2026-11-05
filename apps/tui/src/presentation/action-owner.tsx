import { useAction, type UIActionHandler } from "@sytui/react";

/**
 * Owns `handler` for `commandId` while it is mounted, beside the controls that carry the command.
 * The command is refused once the surface that mounted it is gone.
 */
export function ActionOwner({
  commandId,
  handler,
}: {
  readonly commandId: string;
  readonly handler: UIActionHandler;
}): null {
  useAction(commandId, handler);
  return null;
}
