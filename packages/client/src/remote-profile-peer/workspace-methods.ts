import {
  parseSessionForkLinks,
  parseSessionForkResult,
  type SessionForkLink,
  type SessionForkResult,
} from "../../../protocol/src/session-fork.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import type {
  RemoteWorkspaceSnapshot,
  RemoteProfilePeerWithTransfer,
} from "../remote-profile-peer.ts";
import { resultObject } from "./wire.ts";
import type { PeerContext } from "./peer-context.ts";

export function workspaceMethods(
  ctx: PeerContext,
): Pick<
  RemoteProfilePeerWithTransfer,
  | "openWorkspace"
  | "refreshSavedSidebar"
  | "getSavedSidebar"
  | "subscribeSavedSidebarChanges"
  | "forkSession"
  | "listSessionForks"
  | "workspaceDirectories"
> {
  const { foreground, workspace, call, refreshSavedSidebar, savedSidebar, savedListeners } = ctx;
  return {
    async openWorkspace(): Promise<RemoteWorkspaceSnapshot> {
      return foreground(async () => workspace(await call("client.runtime.open", {})));
    },
    refreshSavedSidebar,
    getSavedSidebar: (profileId) => savedSidebar.get(profileId),
    subscribeSavedSidebarChanges: (listener) => {
      if (!ctx.disconnected) savedListeners.add(listener);
      return () => {
        savedListeners.delete(listener);
      };
    },
    async forkSession(request): Promise<SessionForkResult> {
      const result = parseSessionForkResult(
        await call("client.session.fork", {
          targetProfileId: request.targetProfileId,
          excerptChars: request.excerptChars,
          ...(request.messageId === undefined ? {} : { messageId: request.messageId }),
          ...(request.title === undefined ? {} : { title: request.title }),
        }),
      );
      if (result === undefined) throw new Error("private runtime returned an invalid fork result");
      return result;
    },
    async listSessionForks(): Promise<readonly SessionForkLink[]> {
      const forks = parseSessionForkLinks(await call("client.session.forks.list", {}));
      if (forks === undefined) throw new Error("private runtime returned an invalid fork list");
      return forks;
    },
    async workspaceDirectories(action, path) {
      const result = resultObject(
        await call("client.workspace.directories", {
          action,
          ...(path === undefined ? {} : { path }),
        }),
      );
      if (result["ok"] === false && typeof result["reason"] === "string")
        return { ok: false, reason: result["reason"] };
      const directories = result["directories"];
      const warnings = result["warnings"];
      if (
        result["ok"] === true &&
        Array.isArray(directories) &&
        directories.every((directory) => typeof directory === "string") &&
        Array.isArray(warnings) &&
        warnings.every(
          (warning) =>
            typeof warning === "object" &&
            warning !== null &&
            typeof (warning as ControlObject)["path"] === "string" &&
            typeof (warning as ControlObject)["reason"] === "string",
        )
      )
        return {
          ok: true,
          directories,
          warnings: (warnings as ControlObject[]).map((warning) => ({
            path: warning["path"] as string,
            reason: warning["reason"] as string,
          })),
        };
      throw new Error("private runtime returned an invalid directories result");
    },
  };
}
