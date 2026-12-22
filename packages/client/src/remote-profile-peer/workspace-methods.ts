import {
  parseSessionForkLinks,
  parseSessionForkResult,
  type SessionForkLink,
  type SessionForkResult,
} from "../../../protocol/src/session-fork.ts";
import {
  parseSessionPackResult,
  parseSessionUnpackResult,
  type SessionPackResult,
  type SessionUnpackResult,
} from "../../../protocol/src/session-pack.ts";
import type {
  RemoteWorkspaceSnapshot,
  RemoteProfilePeerWithTransfer,
} from "../remote-profile-peer.ts";
import { resultObject } from "./wire.ts";
import type { PeerContext } from "./peer-context.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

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
  | "packSession"
  | "unpackSession"
  | "workspaceDirectories"
> {
  const { foreground, workspace, call, refreshSavedSidebar, savedSidebar, savedListeners } = ctx;
  return {
    async openWorkspace(directory?: string): Promise<RemoteWorkspaceSnapshot> {
      const params = directory === undefined ? {} : { workspace: directory };
      return foreground(async () => workspace(await call("client.runtime.open", params)));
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
          excerptChars: request.excerptChars,
          ...(request.messageId === undefined ? {} : { messageId: request.messageId }),
          ...(request.title === undefined ? {} : { title: request.title }),
        }),
      );
      if (result === undefined) throw new Error("private runtime returned an invalid fork result");
      return result;
    },
    async packSession(request): Promise<SessionPackResult> {
      const result = parseSessionPackResult(await call("client.session.pack", { ...request }));
      if (result === undefined) throw new Error("private runtime returned an invalid pack result");
      return result;
    },
    async unpackSession(request): Promise<SessionUnpackResult> {
      const result = parseSessionUnpackResult(await call("client.session.unpack", { ...request }));
      if (result === undefined)
        throw new Error("private runtime returned an invalid unpack result");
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
            isRecord(warning) &&
            typeof warning["path"] === "string" &&
            typeof warning["reason"] === "string",
        )
      )
        return {
          ok: true,
          directories,
          warnings: warnings.map((warning) => ({
            path: String(warning["path"]),
            reason: String(warning["reason"]),
          })),
        };
      throw new Error("private runtime returned an invalid directories result");
    },
  };
}
