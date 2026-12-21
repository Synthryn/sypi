import type { ManagedFileContext } from "./context.ts";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { readFileRange, type FileReadRange, type FileReadResult } from "../file-read.ts";
import {
  type FileSnapshot,
  type ManagedFileToolResult,
  type ManagedSkillResources,
  type ManagedSkillSource,
} from "./types.ts";
import {
  checkPathComponents,
  digest,
  filePath,
  identifyResource,
  inside,
  nonEmptyText,
  relativeParts,
  resourceIdentity,
  sameResource,
  validateCall,
  validateManagedFileReadRange,
} from "./identity.ts";
import { readSnapshot } from "./snapshot.ts";
import {
  cancelIntent,
  finish,
  inputJournalIntent,
  operationIdentity,
  priorEffect,
} from "./intent.ts";

export function createReadOperations(ctx: ManagedFileContext) {
  const {
    options,
    root,
    execution,
    scope,
    grants,
    consent,
    consentGrants,
    grantFor,
    approve,
    revoked,
    hasCurrentAuthority,
    withCall,
  } = ctx;
  const read = async (
    untrustedInput: {
      readonly callId: string;
      readonly path: string;
      readonly range?: FileReadRange;
    },
    source?: ManagedSkillSource,
  ): Promise<ManagedFileToolResult> => {
    const ranged = Object.hasOwn(untrustedInput, "range");
    const args = validateCall(
      untrustedInput,
      ranged ? ["callId", "path", "range"] : ["callId", "path"],
    );
    const range = ranged ? validateManagedFileReadRange(args["range"]) : undefined;
    const callId = nonEmptyText(args["callId"], "tool call id");
    const resource = filePath(root, args["path"]);
    const denied = ctx.deniedRefusal(resource.path);
    if (denied) return denied;
    const envRefused = await ctx.envFileRefusal(resource.path);
    if (envRefused) return envRefused;
    const sourceGrant = source
      ? grants.find(
          (candidate) =>
            candidate.id === source.grantId &&
            candidate.operations.has("read") &&
            inside(candidate.directory, resource.path),
        )
      : undefined;
    // A Skill resource read stays bound to the grant that admitted its Skill, so revoking that
    // grant stops it even when another grant also covers the directory.
    const grant = source
      ? sourceGrant && grantFor("read", resource.path, callId, sourceGrant)
      : grantFor("read", resource.path, callId);
    const sourceCurrent = async (): Promise<boolean> => {
      if (!source) return true;
      try {
        await checkPathComponents(root, source.skillDirectory);
        const info = await lstat(source.skillDirectory, { bigint: true });
        const target = await lstat(resource.path, { bigint: true });
        return (
          info.isDirectory() &&
          !info.isSymbolicLink() &&
          sameResource(resourceIdentity(info), source.directoryIdentity) &&
          inside(source.skillDirectory, resource.path) &&
          target.isFile() &&
          !target.isSymbolicLink() &&
          target.nlink === 1n
        );
      } catch {
        return false;
      }
    };
    if (!(await sourceCurrent())) return { status: "denied", reason: "policy" };
    if (!grant) return { status: "denied", reason: "policy" } as const;
    if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
    if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK)
      throw new Error("safe managed file open is unavailable");
    const identity = await identifyResource(root, resource.path);
    if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
    const operation = {
      kind: range ? "managed-file-read-range" : "managed-file-read",
      ...(range ? { offset: range.offset, length: range.length } : {}),
      ...operationIdentity({ root, resource, identity, execution, scope, grantId: grant.id }),
      ...(source
        ? {
            skillSource: {
              skillId: source.skillId,
              skillDirectory: source.skillDirectory,
              sourceFile: source.sourceFile,
              grantId: source.grantId,
              directoryIdentity: {
                device: source.directoryIdentity.device,
                inode: source.directoryIdentity.inode,
              },
            },
          }
        : {}),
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
            range: range ?? null,
          }),
        ),
      );
      const approved = await approve(
        grant.id,
        () =>
          options.owner.requestRead?.({
            approvalBinding,
            callId,
            execution,
            grantId: grant.id,
            ceilingGrantId: consentGrants.get(grant.id)?.base.id ?? grant.id,
            path: resource.relativePath,
            workspaceRoot: root,
            resourcePath: resource.path,
            resourceIdentity: identity,
            journalScope: scope,
            expectedRevision: `identity:${identity.device}:${identity.inode}`,
            replacement: "",
          }) ?? Promise.resolve(undefined),
        () => ({ approvalId: grant.id }),
        approvalBinding,
      );
      if (!approved) return ctx.refuseAtApproval(callId, signature, operation);
    }
    return withCall(callId, signature, async () => {
      const intent = await inputJournalIntent(options.journal, scope, callId, operation);
      const prior = priorEffect(intent);
      if (prior) return prior;
      if (!(await sourceCurrent()))
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? {
            status: "denied",
            reason: "policy",
          }
        );
      if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id)) {
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? {
            status: "denied",
            reason: "revoked",
          }
        );
      }
      if (range) {
        let handle: Awaited<ReturnType<typeof open>> | undefined;
        let result: FileReadResult;
        try {
          if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK)
            throw new Error("safe managed file open is unavailable");
          await checkPathComponents(root, resource.path);
          handle = await open(
            resource.path,
            constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
          );
          const before = await handle.stat({ bigint: true });
          if (!before.isFile() || !sameResource(resourceIdentity(before), identity))
            throw new Error("managed file changed before range read");
          if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id))
            return (
              (await cancelIntent(options.journal, scope, callId)) ?? {
                status: "denied",
                reason: "revoked",
              }
            );
          result = await readFileRange(handle, range);
          const after = await handle.stat({ bigint: true });
          await checkPathComponents(root, resource.path);
          const afterPath = await lstat(resource.path, { bigint: true });
          if (
            !afterPath.isFile() ||
            !sameResource(resourceIdentity(afterPath), identity) ||
            !sameResource(resourceIdentity(after), identity) ||
            before.size !== after.size ||
            before.mtimeNs !== after.mtimeNs ||
            before.ctimeNs !== after.ctimeNs ||
            before.size !== afterPath.size ||
            before.mtimeNs !== afterPath.mtimeNs ||
            before.ctimeNs !== afterPath.ctimeNs
          )
            throw new Error("managed file changed during range read");
        } catch (error) {
          if (!(await finish(options.journal, scope, callId, "failed")))
            return { status: "reconcile", reason: "result-unavailable" };
          throw error;
        } finally {
          await handle?.close();
        }
        if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id))
          return (
            (await cancelIntent(options.journal, scope, callId)) ?? {
              status: "denied",
              reason: "revoked",
            }
          );
        const readResult = {
          status: "completed",
          operation: "read-range",
          offset: result.offset,
          requestedBytes: result.requestedBytes,
          bytesRead: result.bytesRead,
          eof: result.eof,
          ...(result.encoding === "utf-8"
            ? ({ encoding: "utf-8", text: result.text } as const)
            : ({ encoding: "binary", diagnostic: result.diagnostic } as const)),
        } as const;
        if (!source && result.encoding === "utf-8" && options.originalStore) {
          if (!intent.effect) return { status: "reconcile", reason: "result-unavailable" };
          try {
            await options.originalStore.capture(intent.effect, { operation, result: readResult });
          } catch {
            return { status: "reconcile", reason: "result-unavailable" };
          }
        }
        if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id))
          return (
            (await cancelIntent(options.journal, scope, callId)) ?? {
              status: "denied",
              reason: "revoked",
            }
          );
        if (!(await finish(options.journal, scope, callId, "completed")))
          return { status: "reconcile", reason: "result-unavailable" };
        if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id))
          return { status: "reconcile", reason: "prior-effect" };
        return readResult;
      }
      let snapshot: FileSnapshot;
      try {
        snapshot = await readSnapshot(root, resource.path);
      } catch (error) {
        if (!(await finish(options.journal, scope, callId, "failed"))) {
          return { status: "reconcile", reason: "result-unavailable" };
        }
        throw error;
      }
      if (await revoked(grant.id)) {
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? {
            status: "denied",
            reason: "revoked",
          }
        );
      }
      if (!(await sourceCurrent()))
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? {
            status: "denied",
            reason: "policy",
          }
        );
      if (!sameResource(snapshot.identity, identity)) {
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? {
            status: "stale",
            revision: snapshot.revision,
          }
        );
      }
      const readResult = {
        status: "completed",
        operation: "read",
        text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(snapshot.bytes),
        revision: snapshot.revision,
        ...(source
          ? {
              skillResource: {
                skillId: source.skillId,
                sourceFile: source.sourceFile,
                resourcePath: relative(source.skillDirectory, resource.path),
              },
            }
          : {}),
      } as const;
      if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id))
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? {
            status: "denied",
            reason: "revoked",
          }
        );
      if (!source && options.originalStore) {
        if (!intent.effect) return { status: "reconcile", reason: "result-unavailable" };
        try {
          await options.originalStore.capture(intent.effect, { operation, result: readResult });
        } catch {
          return { status: "reconcile", reason: "result-unavailable" };
        }
      }
      if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id))
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? {
            status: "denied",
            reason: "revoked",
          }
        );
      if (!(await finish(options.journal, scope, callId, "completed")))
        return { status: "reconcile", reason: "result-unavailable" };
      if (!(await sourceCurrent()) || (await revoked(grant.id)) || !hasCurrentAuthority(grant.id))
        return { status: "reconcile", reason: "prior-effect" };
      return readResult;
    });
  };
  const skillSources = options.skillSources?.map((source) =>
    Object.freeze({ ...source, directoryIdentity: Object.freeze({ ...source.directoryIdentity }) }),
  );
  const skillResources: ManagedSkillResources | undefined = skillSources?.length
    ? Object.freeze({
        read: async (resourceInput: {
          readonly callId: string;
          readonly skillId: string;
          readonly path: string;
        }): Promise<ManagedFileToolResult> => {
          const args = validateCall(resourceInput, ["callId", "skillId", "path"]);
          const source = skillSources.find((candidate) => candidate.skillId === args["skillId"]);
          if (!source) return { status: "denied", reason: "policy" };
          const path = relativeParts(args["path"], "Skill resource path").join(sep);
          return read(
            {
              callId: nonEmptyText(args["callId"], "tool call id"),
              path: relative(root, join(source.skillDirectory, path)),
            },
            source,
          );
        },
      })
    : undefined;
  return { read, skillResources };
}
