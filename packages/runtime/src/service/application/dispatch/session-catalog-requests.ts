import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { sypiState } from "../../../context/added-root-policy.ts";
import {
  catalogIdentifier,
  catalogSequence,
  prepareSessionCatalogQuery,
  prepareSessionMetadataValues,
  type SessionCatalogQuery,
  type SessionMetadataValues,
} from "../../../../../protocol/src/session-catalog.ts";
import { addWorkspaceDirectory, broadRoots } from "../../../context/workspace-directories.ts";
import { MAX_FORK_EXCERPT } from "../../../../../protocol/src/session-fork.ts";
import { forkSession, linkHandoff } from "../../session-fork.ts";
import {
  importHistorySession,
  packSession,
  unpackSession,
  type PackDeps,
} from "../../session-pack.ts";
import {
  objectParamsWithOptional,
  identifier,
  rpcError,
  response,
  objectParams,
} from "../rpc-frames.ts";
import { sessionIdentity } from "../session-state.ts";
import { parseSessionState, type SessionState } from "../../../sessions/session-state.ts";
import { releaseDirenv } from "../command-environment-prompts.ts";
import { CLIENT_ID, HISTORY_ID } from "../runtime-state.ts";
import type { RuntimeContext } from "../context.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";
import { ownersOf } from "../folder-owners.ts";
import { chatElsewhere, folderElsewhere, inTurn, renewSeed } from "../session-home.ts";
import { dropWaiting, stillOwned } from "../left-private.ts";
import { hiddenFrom, knownTo, listedRows, markPrivate, privateElsewhere } from "../private-work.ts";

export async function handleSessionCatalogRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call, connectionId } = rpcRequest;
  const own = () => ctx.windowOf(connectionId).session;
  const windowFolder = () => ctx.windowOf(connectionId).workspace ?? ctx.launchWorkspace;
  // A window lists and changes only the chats of its folder and those that recorded none yet.
  const elsewhere = async (sessionId: string) => {
    const cwd = await folderElsewhere(ctx, windowFolder(), sessionId);
    return cwd === undefined ? undefined : rpcError(call, -32004, chatElsewhere(cwd));
  };
  /** Whether the session and this window are both private. */
  const privateToo = async (sessionId: string) => {
    if (!ctx.runTools.addresses.privateConnections.has(connectionId)) return false;
    const saved = await ctx.journal.readSessionState(sessionIdentity(stateDirectory, sessionId));
    return parseSessionState(saved).private === true;
  };
  // `session.create` marks the sessions it starts; a copy or an import comes about without it.
  const keepPrivate = async (sessionId: string) => {
    if (!ctx.runTools.addresses.privateConnections.has(connectionId)) return;
    markPrivate(ctx, sessionId);
    ctx.openedSessions.get(connectionId)?.add(sessionId);
    const state: SessionState = { version: 1, private: true };
    await ctx.journal.writeSessionState(
      { ...own().identity, sessionId },
      own().profile.id,
      JSON.stringify(state),
    );
  };
  const { activeTurns, profileCatalog, views, workspaceDirectory, stateDirectory } = ctx;
  const deleteUnopened = async (target: string) => {
    if (target === own().identity.sessionId)
      return response(call, {
        status: "refused",
        reason: "this is the open session; switch to another one first",
      });
    if ([...ctx.windows.values()].some(({ session }) => session.identity.sessionId === target))
      return response(call, {
        status: "refused",
        reason: "this session is open in another window; close it there first",
      });
    const unknown = !knownTo(ctx, connectionId)(target);
    if (unknown && stillOwned(ctx, target))
      return response(call, {
        status: "refused",
        reason: "its window may still come back to it; try again in a few minutes",
      });
    if (unknown) await dropWaiting(ctx, target);
    const { runtimeId } = sessionIdentity(stateDirectory, own().profile.id);
    const { helpers = [], ...result } = await ctx.journal.deleteSession({
      runtimeId,
      historyId: HISTORY_ID,
      sessionId: target,
    });
    const gone = ctx.sessions.get(target);
    if (result.status === "deleted") {
      if (gone !== undefined) releaseDirenv(gone.identity);
      const serving = ctx.pluginSessions.get(own().identity.sessionId);
      // Its helpers have sessions of their own, erased with it.
      for (const sessionId of [target, ...helpers]) {
        // A session never loaded here is announced from the serving one, under its own id.
        if (serving && !ctx.pluginSessions.has(sessionId))
          ctx.pluginSessions.set(sessionId, {
            ...serving,
            context: { kind: "session", runtimeId, historyId: HISTORY_ID, sessionId },
          });
        // Plugins keep state by session: closed ends it for now, deleted means erase it.
        ctx.sessionPluginEvent(sessionId, "session.closed");
        ctx.sessionPluginEvent(sessionId, "session.deleted");
        ctx.pluginSessions.delete(sessionId);
        ctx.sessions.delete(sessionId);
      }
      if (ctx.seed.identity.sessionId === target) await renewSeed(ctx, true);
    }
    return response(call, result);
  };
  switch (call.method) {
    case "client.session.fork": {
      const params = objectParamsWithOptional(
        call.params,
        ["excerptChars"],
        ["messageId", "title"],
      );
      const messageId = params?.["messageId"];
      const excerptChars = params?.["excerptChars"];
      const title = params?.["title"];
      if (
        !params ||
        (messageId !== undefined && !identifier(messageId)) ||
        (title !== undefined && (typeof title !== "string" || title.length > 128)) ||
        !Number.isSafeInteger(excerptChars) ||
        (excerptChars as number) < 1 ||
        (excerptChars as number) > MAX_FORK_EXCERPT
      )
        return rpcError(call, -32602, "invalid fork request");
      if (activeTurns.size > 0 || ctx.userShellRun !== undefined)
        return rpcError(call, -32009, "a run is active; stop it before forking a session");
      if (profileCatalog.loadProfile(own().profile.id)?.status !== "available")
        return rpcError(call, -32004, "the fork's profile is unavailable");
      const sessionId = randomUUID();
      try {
        await keepPrivate(sessionId); // first, so the copy is never listed without the mark
        const fork = await forkSession(
          { journal: ctx.journal, views },
          { identity: own().identity, profileId: own().profile.id },
          {
            targetSessionId: sessionId,
            messageId: typeof messageId === "string" ? messageId : null,
            excerptChars: excerptChars as number,
            ...(typeof title === "string" ? { title } : {}),
          },
        );
        return response(call, {
          sessionId,
          messageId: fork.messageId,
          excerpt: fork.excerpt,
          copied: fork.submissions.length,
        });
      } catch (error) {
        return rpcError(
          call,
          -32009,
          error instanceof Error ? error.message : "the session could not be forked",
        );
      }
    }
    case "client.session.pack":
    case "client.session.unpack": {
      const packing = call.method === "client.session.pack";
      const params = packing
        ? objectParams(call.params, ["sessionId", "path", "includeFiles", "maxBytes"])
        : objectParamsWithOptional(call.params, ["path", "maxBytes", "apply"], ["history"]);
      const path = params?.["path"];
      const maxBytes = params?.["maxBytes"];
      if (
        !params ||
        typeof path !== "string" ||
        path.length === 0 ||
        path.length > 4096 ||
        !isAbsolute(path) ||
        !Number.isSafeInteger(maxBytes) ||
        (maxBytes as number) < 1 ||
        (packing
          ? !catalogIdentifier(params["sessionId"]) || typeof params["includeFiles"] !== "boolean"
          : typeof params["apply"] !== "boolean" ||
            (params["history"] !== undefined && typeof params["history"] !== "boolean"))
      )
        return rpcError(call, -32602, "invalid session pack request");
      const deps: PackDeps = {
        journal: ctx.journal,
        toolCards: ctx.toolCards,
        views,
        redactor: ctx.redactor,
        stateDirectory,
        workspace: workspaceDirectory,
        clientId: CLIENT_ID,
        profileName: (id) => {
          const entry = profileCatalog.loadProfile(id);
          return entry?.status === "available" ? entry.definition.displayName : "profile";
        },
      };
      try {
        if (packing)
          return response(
            call,
            await packSession(
              deps,
              { ...own().identity, sessionId: params["sessionId"] as string },
              {
                path,
                includeFiles: params["includeFiles"] as boolean,
                maxBytes: maxBytes as number,
                privateRoots: sypiState(stateDirectory, process.env),
                profileId: own().profile.id,
              },
            ),
          );
        if (
          params["apply"] === true &&
          profileCatalog.loadProfile(own().profile.id)?.status !== "available"
        )
          return rpcError(call, -32004, "the profile is unavailable");
        const sessionId = randomUUID();
        // Before its text is stored: an import that fails half-way must not leave it unmarked.
        if (params["apply"] === true) await keepPrivate(sessionId);
        const unpacked = await (params["history"] === true ? importHistorySession : unpackSession)(
          deps,
          own().identity,
          own().profile.id,
          {
            path,
            maxBytes: maxBytes as number,
            apply: params["apply"] as boolean,
            sessionId,
          },
        );
        return response(call, unpacked);
      } catch (error) {
        return rpcError(
          call,
          -32009,
          error instanceof Error ? error.message : "the session pack request failed",
        );
      }
    }
    case "client.session.forks.list": {
      if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
      const hidden = await privateElsewhere(ctx, connectionId);
      const forks = await ctx.journal.readForkLinks();
      return response(call, {
        forks: forks.filter(
          (fork) => !hidden.has(fork.sessionId) && !hidden.has(fork.parentSessionId),
        ),
      });
    }
    case "client.workspace.directories": {
      const params = objectParamsWithOptional(call.params, ["action"], ["path"]);
      const action = params?.["action"];
      const path = params?.["path"];
      if (
        !params ||
        (action !== "list" && action !== "add" && action !== "remove") ||
        (action === "list") !== (path === undefined) ||
        (path !== undefined && (typeof path !== "string" || path.length > 4096))
      )
        return rpcError(call, -32602, "invalid directories request");
      // Each window lists and changes the directories added to its own folder.
      const folder = await ownersOf(ctx, windowFolder());
      const current = folder.directories.read();
      let wanted: readonly string[] | string = current;
      if (action === "add")
        wanted = await addWorkspaceDirectory(current, path as string, {
          workspace: folder.workspace.directory,
          stateDirectory,
        });
      else if (action === "remove")
        wanted = current.includes(path as string)
          ? current.filter((kept) => kept !== path)
          : `${path as string} was not added`;
      if (typeof wanted === "string") return response(call, { ok: false, reason: wanted });
      if (wanted !== current) {
        folder.directories.write(wanted);
        folder.mcp.rootsChanged();
      }
      return response(call, {
        ok: true,
        directories: [...wanted],
        warnings: broadRoots(wanted, { workspace: folder.workspace.directory, stateDirectory }).map(
          (broad) => ({ ...broad }),
        ),
      });
    }
    case "client.session.handoff.link": {
      const params = objectParams(call.params, ["excerpt"]);
      const excerpt = params?.["excerpt"];
      if (!params || typeof excerpt !== "string" || Array.from(excerpt).length > MAX_FORK_EXCERPT)
        return rpcError(call, -32602, "invalid handoff link request");
      if (profileCatalog.loadProfile(own().profile.id)?.status !== "available")
        return rpcError(call, -32004, "the handoff's profile is unavailable");
      const sessionId = randomUUID();
      try {
        await keepPrivate(sessionId);
        await linkHandoff(
          { journal: ctx.journal },
          { identity: own().identity, profileId: own().profile.id },
          { targetSessionId: sessionId, excerpt },
        );
        return response(call, { sessionId, linked: true });
      } catch (error) {
        return rpcError(
          call,
          -32009,
          error instanceof Error ? error.message : "the handoff could not be linked",
        );
      }
    }
    case "client.session.catalog.page": {
      const params = objectParamsWithOptional(call.params, ["query"], ["cursor"]);
      const cursor = params?.["cursor"];
      if (
        !params ||
        (Object.hasOwn(params, "cursor") &&
          (typeof cursor !== "string" || cursor.length === 0 || cursor.length > 16384))
      )
        return rpcError(call, -32602, "invalid parameters");
      let query: SessionCatalogQuery;
      try {
        query = prepareSessionCatalogQuery(params["query"]);
      } catch {
        return rpcError(call, -32602, "invalid session catalogue query");
      }
      const { runtimeId } = sessionIdentity(stateDirectory, own().profile.id);
      const page = await ctx.journal.pageSessionCatalog(
        { runtimeId, historyId: HISTORY_ID, clientId: null },
        query,
        typeof cursor === "string" ? cursor : undefined,
        windowFolder().directory,
      );
      return response(call, {
        ...page,
        sessions: listedRows(ctx, connectionId, page.sessions, query.recovery),
      });
    }
    case "client.session.metadata.get": {
      const params = objectParams(call.params, ["sessionId"]);
      if (!params || !catalogIdentifier(params["sessionId"]))
        return rpcError(call, -32602, "invalid session metadata target");
      const refused = await elsewhere(params["sessionId"]);
      if (refused) return refused;
      const { runtimeId } = sessionIdentity(stateDirectory, own().profile.id);
      return response(call, {
        metadata: await ctx.journal.getSessionMetadata(
          { runtimeId, historyId: HISTORY_ID, clientId: null },
          { runtimeId, historyId: HISTORY_ID, sessionId: params["sessionId"] },
        ),
      });
    }
    case "client.session.metadata.update": {
      const params = objectParams(call.params, ["sessionId", "expectedRevision", "values"]);
      if (
        !params ||
        !catalogIdentifier(params["sessionId"]) ||
        !catalogSequence(params["expectedRevision"])
      )
        return rpcError(call, -32602, "invalid session metadata target");
      let values: SessionMetadataValues;
      try {
        values = prepareSessionMetadataValues(params["values"]);
      } catch {
        return rpcError(call, -32602, "invalid session metadata");
      }
      const refused = await elsewhere(params["sessionId"]);
      if (refused) return refused;
      const { runtimeId } = sessionIdentity(stateDirectory, own().profile.id);
      return response(
        call,
        await ctx.journal.updateSessionMetadata(
          { runtimeId, historyId: HISTORY_ID, clientId: null },
          { runtimeId, historyId: HISTORY_ID, sessionId: params["sessionId"] },
          params["expectedRevision"],
          values,
        ),
      );
    }
    case "client.session.delete": {
      const params = objectParams(call.params, ["sessionId"]);
      if (!params || !catalogIdentifier(params["sessionId"]))
        return rpcError(call, -32602, "invalid session delete target");
      // A private window that changed its folder still erases what it started in the first one.
      const target = params["sessionId"];
      const refused = await elsewhere(target);
      if (refused && !(await privateToo(target))) return refused;
      return inTurn(ctx, () => deleteUnopened(target));
    }
    case "client.session.context.blocks": {
      if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
      return response(call, { blocks: await ctx.journal.readContextBlocks(own().identity) });
    }
    case "client.session.context.drop": {
      const params = objectParamsWithOptional(call.params, [], ["turnId"]);
      const turnId = params?.["turnId"];
      if (!params || (turnId !== undefined && !catalogIdentifier(turnId)))
        return rpcError(call, -32602, "invalid context drop request");
      if (activeTurns.size > 0 || ctx.userShellRun !== undefined)
        return response(call, { ok: false, reason: "a run is active; stop it first" });
      return response(
        call,
        await ctx.journal.dropContext(own().identity, typeof turnId === "string" ? turnId : null),
      );
    }
    case "client.session.recorded.page": {
      const params = objectParamsWithOptional(call.params, [], ["cursor"]);
      const cursor = params?.["cursor"];
      if (
        !params ||
        (Object.hasOwn(params, "cursor") &&
          (typeof cursor !== "string" || cursor.length === 0 || cursor.length > 16_384))
      )
        return rpcError(call, -32602, "invalid parameters");
      const { runtimeId } = sessionIdentity(stateDirectory, own().profile.id);
      const page = await ctx.journal.pageSessions(
        { runtimeId, historyId: HISTORY_ID, clientId: null },
        typeof cursor === "string" ? cursor : undefined,
      );
      return response(call, {
        sessions: page.sessions.filter(
          ({ sessionId }) => !hiddenFrom(ctx, connectionId, sessionId),
        ),
        nextCursor: page.nextCursor ?? null,
        truncated: page.truncated,
      });
    }
    default:
      return UNHANDLED;
  }
}
