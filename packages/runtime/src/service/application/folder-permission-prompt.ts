import type { AskFolderPermission } from "../../plugins/folder-permission.ts";
import { showForApproval } from "../../redaction/hidden-text.ts";
import { askInFull } from "../../tools/ask-in-full.ts";
import { askDialog } from "../../tools/dialog.ts";
import type { RuntimeContext, WindowContext } from "./context.ts";
import { newestWindowIn, showsIn } from "./folder-hosts.ts";
import { notify } from "./rpc-frames.ts";
import { appendEvent } from "./session-state.ts";

/**
 * Asks in the newest window of the folder that shows the profile whether a plugin granted only in
 * another folder may work in every folder. TUI, headless and ACP windows all get the question card.
 * With no window there yet (a hook or channel runs for the folder), the first window to show the
 * profile there is asked. A dismissed card or a timeout answers nothing, so the next evaluation asks
 * again. The window that answered is told, so it can say what happened.
 */
export function folderPermissionPrompt(ctx: RuntimeContext): AskFolderPermission {
  const nextWindow = (folderIdentity: string, profileId: string) =>
    new Promise<WindowContext>((found) => {
      const listener = (window: WindowContext) => {
        if (!showsIn(ctx, window, folderIdentity, profileId)) return;
        ctx.windowListeners.delete(listener);
        found(window);
      };
      ctx.windowListeners.add(listener);
    });
  return async (request) => {
    const window =
      newestWindowIn(ctx, request.folderIdentity, request.profileId) ??
      (await nextWindow(request.folderIdentity, request.profileId));
    const target = window.session;
    const [name, folder] = [showForApproval(request.name), showForApproval(request.grantedFolder)];
    const capabilities = request.capabilities.map((capability) => showForApproval(capability));
    const value = await askInFull(
      {
        kind: "dialog.ask",
        dialog: "confirm",
        timeoutSeconds: 600,
        title: "Permissions",
        message:
          `${name} has permission only in ${folder}. ` +
          `Give it permission in every folder?\nIt may use: ${capabilities.join(", ")}.`,
        confirmLabel: "Give it permission",
        declineLabel: "Don't allow",
      },
      (spec) =>
        askDialog({
          broker: ctx.runTools.asks,
          sink: (event) => appendEvent(target, event, ctx.fanout),
          identity: target.identity,
          origin: { id: request.packageId, origin: request.origin },
          // A timeout is no answer here: the next evaluation asks again.
          timeoutAnswersNothing: true,
          spec,
        }),
    );
    if (value === "cancelled") return undefined;
    if (value !== "refused" && value.outcome !== "answered") return undefined;
    const choice = value !== "refused" && value.confirmed === true ? "allow" : "deny";
    notify(ctx.fanout, "runtime.plugin.permission.answered", {
      sessionId: target.identity.sessionId,
      name: request.name,
      folder: request.grantedFolder,
      choice,
    });
    return choice;
  };
}
