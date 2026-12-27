import { useEffect } from "react";
import type { ActionRegistry } from "../../actions/registry.ts";
import { liveSessionId } from "../../runtime/pending.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { ImageIntake, ReceiveFiles } from "../images/intake.ts";

export const COMPOSER_PASTE_IMAGE = "composer.pasteImage";

/** Paste image: attaches clipboard images through the terminal (Kitty clipboard protocol) on Ctrl+V. */
export function usePasteImage(view: {
  readonly actions: ActionRegistry;
  readonly client: ClientStore;
  readonly sessionId: string;
  readonly intake: ImageIntake | undefined;
  readonly receive: ReceiveFiles | undefined;
  readonly setNotice: (notice: string, fix?: string) => void;
}): void {
  const { actions, client, sessionId, intake, receive, setNotice } = view;
  useEffect(
    () =>
      // The composer mounts over registries that declare nothing too (previews), so it names itself.
      actions.provide({
        id: COMPOSER_PASTE_IMAGE,
        title: "Paste image from clipboard",
        run: async () => {
          if (intake === undefined || receive === undefined) return;
          const told = await intake.pasteClipboard(liveSessionId(client, sessionId), receive);
          // A failure stays on screen, with the retry beside it, until the person acts.
          if (told !== undefined) setNotice(told, COMPOSER_PASTE_IMAGE);
        },
      }),
    [actions, client, sessionId, intake, receive, setNotice],
  );
}
