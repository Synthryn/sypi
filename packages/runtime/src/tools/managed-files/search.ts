import type { ManagedFileContext } from "./context.ts";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { type Journal } from "../../storage/journal.ts";
import { MAX_FILE_READ_BYTES, type FileReadRange } from "../file-read.ts";
import {
  searchFileRange,
  searchFileText,
  validateFileSearchQuery,
  validateFileSearchRange,
  validateFileSearchResultLimit,
} from "../file-search.ts";
import {
  searchDefaults,
  searchWorkspace,
  validateWorkspaceSearch,
  type FileSearchMode,
  type WorkspaceSearchInput,
} from "../workspace-search.ts";
import { type ManagedFileResourceIdentity, type ManagedFileToolResult } from "./types.ts";
import {
  checkPathComponents,
  digest,
  filePath,
  hasOnlyKeys,
  identifyResource,
  nonEmptyText,
  relativeParts,
  resourceIdentity,
  sameResource,
  validateCall,
} from "./identity.ts";
import {
  cancelIntent,
  finish,
  inputJournalIntent,
  operationIdentity,
  priorEffect,
} from "./intent.ts";
import { reuseStoredSearchResult } from "./retained.ts";

export function createSearchOperations(ctx: ManagedFileContext) {
  const {
    options,
    root,
    rootInfo,
    execution,
    scope,
    configuredExcludes,
    consent,
    grantFor,
    approve,
    revoked,
    hasCurrentAuthority,
    withCall,
  } = ctx;
  const search = async (
    untrustedInput: {
      readonly callId: string;
      readonly path: string;
      readonly query: string;
      readonly range: FileReadRange;
      readonly maxResults: number;
      /** Workspace searches only: read text for a regular expression, case folding or context. */
      readonly mode?: FileSearchMode;
    },
    workspace?: {
      readonly grants: Set<string>;
      readonly signal: AbortSignal;
      readonly checkDirectory: (path: string) => Promise<void>;
      /** Runs a wait for the person (an approval) without it counting against the search deadline. */
      readonly holdDeadline: <T>(wait: () => Promise<T>) => Promise<T>;
    },
  ): Promise<ManagedFileToolResult> => {
    const { mode, ...legacyInput } = untrustedInput;
    const args = validateCall(legacyInput, ["callId", "path", "query", "range", "maxResults"]);
    const callId = nonEmptyText(args["callId"], "tool call id");
    const resource = filePath(root, args["path"]);
    const denied = ctx.deniedRefusal(resource.path);
    if (denied) return denied;
    const envRefused = await ctx.envFileRefusal(resource.path);
    if (envRefused) return envRefused;
    const query = args["query"];
    validateFileSearchQuery(query);
    const rangeValue = args["range"];
    if (!hasOnlyKeys(rangeValue, ["offset", "length"])) {
      throw new TypeError("file search range contains missing or unsupported fields");
    }
    const range = validateFileSearchRange(rangeValue);
    if (!workspace && range.length > MAX_FILE_READ_BYTES) {
      throw new RangeError(`file search range must not exceed ${MAX_FILE_READ_BYTES} bytes`);
    }
    const maxResults = validateFileSearchResultLimit(args["maxResults"]);
    if (typeof query !== "string") throw new TypeError("file search query must be a string");

    const grant = grantFor("read", resource.path, callId);
    if (!grant) return { status: "denied", reason: "policy" } as const;
    workspace?.grants.add(grant.id);
    if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
    const originalStore = options.originalStore;
    if (!originalStore) return { status: "reconcile", reason: "result-unavailable" } as const;

    let submission: Awaited<ReturnType<Journal["readSubmission"]>>;
    try {
      submission = await options.journal.readSubmission(scope);
    } catch {
      return { status: "reconcile", reason: "outcome-unknown" } as const;
    }
    if (!submission) return { status: "reconcile", reason: "outcome-unknown" } as const;
    const prior = submission.effects.find((effect) => effect.effectId === callId);
    if (prior) {
      if (prior.outcome !== "completed" || prior.resultSequence === null) {
        return {
          status: "reconcile",
          reason: prior.recovery === "outcome-unknown" ? "outcome-unknown" : "prior-effect",
          recovery: prior.recovery,
        } as const;
      }
      if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id)) {
        return { status: "denied", reason: "revoked" } as const;
      }
      const reused = await reuseStoredSearchResult({
        originalStore,
        journal: options.journal,
        scope,
        effect: prior,
        callId,
        root,
        resource,
        execution,
        grantId: grant.id,
        query,
        range,
        maxResults,
      });
      if (reused && ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id))) {
        return { status: "denied", reason: "revoked" } as const;
      }
      return reused ?? { status: "reconcile", reason: "prior-effect" };
    }

    workspace?.signal.throwIfAborted();
    await workspace?.checkDirectory(relative(root, dirname(resource.path)));
    const identity = await identifyResource(root, resource.path);
    if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
    const operation = {
      kind: "managed-file-search",
      ...operationIdentity({ root, resource, identity, execution, scope, grantId: grant.id }),
      query,
      offset: range.offset,
      length: range.length,
      maxResults,
      ...(workspace ? { diagnoseEncoding: true } : {}),
      ...(mode ? { mode } : {}),
    };
    const signature = digest(Buffer.from(JSON.stringify({ callId, operation })));
    if (consent) {
      const approvalBinding = digest(
        Buffer.from(
          JSON.stringify({
            execution,
            callId,
            path: resource.relativePath,
            identity,
            query,
            range,
            maxResults,
            ...(mode ? { mode } : {}),
          }),
        ),
      );
      const hold: <T>(wait: () => Promise<T>) => Promise<T> =
        workspace?.holdDeadline ?? ((wait) => wait());
      const approved = await hold(() =>
        approve(
          grant.id,
          () =>
            options.owner.requestRead?.(
              {
                approvalBinding,
                callId,
                execution,
                grantId: grant.id,
                path: resource.relativePath,
                workspaceRoot: root,
                resourcePath: resource.path,
                resourceIdentity: identity,
                journalScope: scope,
                expectedRevision: `identity:${identity.device}:${identity.inode}`,
                replacement: "",
              },
              workspace?.signal,
            ) ?? Promise.resolve(undefined),
          () => ({ approvalId: grant.id }),
          approvalBinding,
        ),
      );
      workspace?.signal.throwIfAborted();
      if (!approved) {
        // A workspace search denies file by file, each with a call id of its own; only the model's own call is journaled.
        return workspace === undefined
          ? ctx.refuseAtApproval(callId, signature, operation)
          : ({ status: "denied", reason: "approval" } as const);
      }
    }
    return withCall(callId, signature, async () => {
      const intent = await inputJournalIntent(options.journal, scope, callId, operation);
      if (!intent.created) {
        if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
        if (intent.effect?.outcome === "completed" && intent.effect.resultSequence !== null) {
          const reused = await reuseStoredSearchResult({
            originalStore,
            journal: options.journal,
            scope,
            effect: intent.effect,
            callId,
            root,
            resource,
            execution,
            grantId: grant.id,
            query,
            range,
            maxResults,
          });
          if (reused) {
            return (await revoked(grant.id)) || !hasCurrentAuthority(grant.id)
              ? { status: "denied", reason: "revoked" }
              : reused;
          }
        }
        return priorEffect(intent) ?? { status: "reconcile", reason: "prior-effect" };
      }
      if (!intent.effect) return { status: "reconcile", reason: "prior-effect" } as const;
      if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id)) {
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? {
            status: "denied",
            reason: "revoked",
          }
        );
      }

      let handle: Awaited<ReturnType<typeof open>> | undefined;
      let searched: Awaited<ReturnType<typeof searchFileRange>> &
        Partial<Awaited<ReturnType<typeof searchFileText>>>;
      try {
        await checkPathComponents(root, resource.path);
        if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK)
          throw new Error("safe managed file open is unavailable");
        workspace?.signal.throwIfAborted();
        await workspace?.checkDirectory(relative(root, dirname(resource.path)));
        handle = await open(
          resource.path,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        const before = await handle.stat({ bigint: true });
        if (!before.isFile()) throw new TypeError("managed file tools support regular files only");
        if (!sameResource(resourceIdentity(before), identity)) {
          throw new Error("managed file changed before search");
        }
        await workspace?.checkDirectory(relative(root, dirname(resource.path)));
        workspace?.signal.throwIfAborted();
        if (await revoked(grant.id)) {
          return (
            (await cancelIntent(options.journal, scope, callId)) ?? {
              status: "denied",
              reason: "revoked",
            }
          );
        }

        searched = mode
          ? await searchFileText(handle, query, mode, range, maxResults, workspace?.signal)
          : await searchFileRange(
              handle,
              query,
              range,
              maxResults,
              Boolean(workspace),
              workspace?.signal,
            );
        await workspace?.checkDirectory(relative(root, dirname(resource.path)));
        const after = await handle.stat({ bigint: true });
        if (
          !sameResource(resourceIdentity(after), identity) ||
          before.size !== after.size ||
          before.mtimeNs !== after.mtimeNs ||
          before.ctimeNs !== after.ctimeNs
        ) {
          throw new Error("managed file changed during search");
        }
        if (await revoked(grant.id)) {
          return (
            (await cancelIntent(options.journal, scope, callId)) ?? {
              status: "denied",
              reason: "revoked",
            }
          );
        }
      } catch (error) {
        if (!(await finish(options.journal, scope, callId, "failed"))) {
          return { status: "reconcile", reason: "result-unavailable" } as const;
        }
        throw error;
      } finally {
        await handle?.close();
      }

      const searchResult = Object.freeze({
        status: "completed",
        operation: "search",
        offset: searched.offset,
        requestedBytes: searched.requestedBytes,
        bytesRead: searched.bytesRead,
        matches: Object.freeze([...searched.matches]),
        truncated: searched.truncated,
        ...(searched.diagnostic ? { diagnostic: searched.diagnostic } : {}),
        ...(searched.lines ? { lines: Object.freeze([...searched.lines]) } : {}),
      } as const);
      try {
        await originalStore.capture(intent.effect, { operation, result: searchResult });
      } catch {
        return { status: "reconcile", reason: "result-unavailable" } as const;
      }
      if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id)) {
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? {
            status: "denied",
            reason: "revoked",
          }
        );
      }
      if (!(await finish(options.journal, scope, callId, "completed"))) {
        return { status: "reconcile", reason: "result-unavailable" } as const;
      }
      if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id)) {
        return { status: "reconcile", reason: "prior-effect" } as const;
      }
      return searchResult;
    });
  };

  const workspaceSearch = async (
    request: WorkspaceSearchInput,
    signal?: AbortSignal,
  ): Promise<ManagedFileToolResult> => {
    validateWorkspaceSearch(request);
    if (request.regex && !searchDefaults().regex)
      return {
        status: "rejected",
        reason: "regular-expression search is turned off (search.regex)",
      };
    if (request.regex) {
      try {
        RegExp(request.query, "u");
      } catch (error) {
        return {
          status: "rejected",
          reason: `invalid regular expression: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    const operation = {
      kind: "managed-workspace-search",
      root,
      execution: { ...execution },
      request,
      exclusions: configuredExcludes,
    };
    const signature = digest(Buffer.from(JSON.stringify(operation)));
    return withCall(request.callId, signature, async () => {
      const intent = await inputJournalIntent(options.journal, scope, request.callId, operation);
      if (!intent.created || !intent.effect)
        return priorEffect(intent) ?? { status: "reconcile", reason: "prior-effect" };
      if (!options.originalStore) {
        await finish(options.journal, scope, request.callId, "failed");
        return { status: "reconcile", reason: "result-unavailable" };
      }
      const controller = new AbortController();
      const abort = () => controller.abort(signal?.reason);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      // The search's own work is bounded; the time the person takes over an approval is not.
      const budgetMs = 10_000;
      const deadlineError = new Error("workspace search deadline exceeded");
      let spentMs = 0;
      let resumedAt = Date.now();
      let holds = 0;
      let deadline: NodeJS.Timeout | undefined;
      const arm = () => {
        deadline = setTimeout(
          () => controller.abort(deadlineError),
          Math.max(0, budgetMs - spentMs),
        );
      };
      arm();
      const holdDeadline = async <T>(wait: () => Promise<T>): Promise<T> => {
        if (holds++ === 0) {
          clearTimeout(deadline);
          spentMs += Date.now() - resumedAt;
        }
        try {
          return await wait();
        } finally {
          if (--holds === 0 && !controller.signal.aborted) {
            resumedAt = Date.now();
            arm();
          }
        }
      };
      const directories = new Map<string, ManagedFileResourceIdentity>([
        ["", resourceIdentity(rootInfo)],
      ]);
      const checkDirectory = async (path: string): Promise<void> => {
        controller.signal.throwIfAborted();
        const parts = path ? relativeParts(path, "search directory") : [];
        let current = root;
        for (let index = 0; index <= parts.length; index += 1) {
          const info = await lstat(current, { bigint: true });
          controller.signal.throwIfAborted();
          if (!info.isDirectory() || info.isSymbolicLink())
            throw new Error("workspace search directory is not a real directory");
          const key = parts.slice(0, index).join("/");
          const identity = resourceIdentity(info);
          const pinned = directories.get(key);
          if (pinned && !sameResource(pinned, identity))
            throw new Error("workspace search directory changed");
          directories.set(key, identity);
          const part = parts[index];
          if (part !== undefined) current = join(current, part);
        }
      };
      try {
        const readGrants = new Set<string>();
        const result = await searchWorkspace(
          root,
          request,
          configuredExcludes,
          (file) =>
            search(file, {
              grants: readGrants,
              signal: controller.signal,
              checkDirectory,
              holdDeadline,
            }),
          checkDirectory,
          controller.signal,
        );
        controller.signal.throwIfAborted();
        await options.originalStore.capture(intent.effect, { operation, result });
        controller.signal.throwIfAborted();
        if ((await revoked(...readGrants)) || !hasCurrentAuthority(...readGrants))
          return (
            (await cancelIntent(options.journal, scope, request.callId)) ?? {
              status: "denied",
              reason: "revoked",
            }
          );
        if (!(await finish(options.journal, scope, request.callId, "completed")))
          return { status: "reconcile", reason: "result-unavailable" };
        if ((await revoked(...readGrants)) || !hasCurrentAuthority(...readGrants))
          return { status: "denied", reason: "revoked" };
        controller.signal.throwIfAborted();
        return result;
      } catch (error) {
        const settled = await finish(options.journal, scope, request.callId, "failed");
        // Running out of its own time is an outcome the model can read; a stop, a changed
        // workspace or an unrecorded failure stays an unknown outcome for the person to settle.
        if (settled && controller.signal.reason === deadlineError && !signal?.aborted)
          return { status: "rejected", reason: deadlineError.message };
        throw error;
      } finally {
        clearTimeout(deadline);
        signal?.removeEventListener("abort", abort);
      }
    });
  };

  return { search, workspaceSearch };
}
