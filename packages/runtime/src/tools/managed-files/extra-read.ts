import { constants, existsSync } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { extname, resolve } from "node:path";
import type { ControlObject } from "../../../../protocol/src/session-contract.ts";
import { directoryTree } from "../directory-tree.ts";
import { globWorkspace, type GlobInput } from "../glob.ts";
import { imageMaxBytes, imageMimeType, imageMatchesType } from "../image-read.ts";
import { splitSelectors, type RangePart } from "../../../../protocol/src/meta-address.ts";
import { PdfError, readPdf } from "../pdf/read.ts";
import { defaultSearchExcludes } from "../workspace-search.ts";
import type { ManagedFileContext } from "./context.ts";
import {
  checkPathComponents,
  digest,
  filePath,
  resourceIdentity,
  sameResource,
} from "./identity.ts";
import {
  cancelIntent,
  finish,
  inputJournalIntent,
  operationIdentity,
  priorEffect,
} from "./intent.ts";
import type { ManagedFileResourceIdentity, ManagedFileToolResult } from "./types.ts";

/** The largest PDF read. */
const PDF_MAX_BYTES = 50 * 1024 * 1024;

type Resource = { readonly path: string; readonly relativePath: string };

/** What a journaled read-only operation produced: the result for the model, and what is kept as the original. */
type Produced = {
  readonly result: ManagedFileToolResult;
  readonly original?: ManagedFileToolResult;
};

/**
 * Reads that are not a plain file read: a directory's tree, an image, a glob. Each goes through the
 * same grant, consent, journal and original-capture steps as a file read.
 */
export function createExtraReadOperations(ctx: ManagedFileContext) {
  const { options, root, rootInfo, execution, scope, consent, grantFor, approve, revoked } = ctx;
  const { hasCurrentAuthority, withCall } = ctx;
  const excluded = () => [...defaultSearchExcludes(), ...ctx.configuredExcludes];

  async function journaled(spec: {
    readonly callId: string;
    readonly resource: Resource;
    readonly identity: ManagedFileResourceIdentity;
    readonly kind: string;
    readonly extra: ControlObject;
    readonly produce: () => Promise<Produced>;
  }): Promise<ManagedFileToolResult> {
    const { callId, resource, identity } = spec;
    const grant = grantFor("read", resource.path, callId);
    if (!grant) return { status: "denied", reason: "policy" };
    if (await revoked(grant.id)) return { status: "denied", reason: "revoked" };
    const originalStore = options.originalStore;
    if (!originalStore) return { status: "reconcile", reason: "result-unavailable" };
    const operation = {
      kind: spec.kind,
      ...operationIdentity({ root, resource, identity, execution, scope, grantId: grant.id }),
      ...spec.extra,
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
            ...spec.extra,
            kind: spec.kind,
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
      if (!intent.created || !intent.effect)
        return priorEffect(intent) ?? { status: "reconcile", reason: "prior-effect" };
      const effect = intent.effect;
      const refuse = async (): Promise<ManagedFileToolResult> =>
        (await cancelIntent(options.journal, scope, callId)) ?? {
          status: "denied",
          reason: "revoked",
        };
      if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id)) return refuse();
      let produced: Produced;
      try {
        produced = await spec.produce();
      } catch (error) {
        if (!(await finish(options.journal, scope, callId, "failed")))
          return { status: "reconcile", reason: "result-unavailable" };
        throw error;
      }
      if (produced.result.status !== "completed") {
        if (!(await finish(options.journal, scope, callId, "failed")))
          return { status: "reconcile", reason: "result-unavailable" };
        return produced.result;
      }
      if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id)) return refuse();
      try {
        await originalStore.capture(effect, {
          operation,
          result: produced.original ?? produced.result,
        });
      } catch {
        return { status: "reconcile", reason: "result-unavailable" };
      }
      if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id)) return refuse();
      if (!(await finish(options.journal, scope, callId, "completed")))
        return { status: "reconcile", reason: "result-unavailable" };
      if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id))
        return { status: "reconcile", reason: "prior-effect" };
      return produced.result;
    });
  }

  async function directory(
    input: { readonly callId: string; readonly path: string },
    resource: Resource,
    identity: ManagedFileResourceIdentity,
  ): Promise<ManagedFileToolResult> {
    return journaled({
      callId: input.callId,
      resource,
      identity,
      kind: "managed-directory-read",
      extra: {},
      produce: async () => {
        await checkPathComponents(root, resource.path);
        const before = await lstat(resource.path, { bigint: true });
        if (!before.isDirectory() || !sameResource(resourceIdentity(before), identity))
          throw new Error("managed directory changed before listing");
        const tree = await directoryTree(resource.path, resource.relativePath, excluded());
        const after = await lstat(resource.path, { bigint: true });
        if (!sameResource(resourceIdentity(after), identity))
          throw new Error("managed directory changed during listing");
        return {
          result: {
            status: "completed",
            operation: "read-directory",
            path: resource.relativePath,
            text: tree.text,
            entries: tree.entries,
            truncated: tree.truncated,
          },
        };
      },
    });
  }

  async function image(
    input: { readonly callId: string; readonly path: string },
    resource: Resource,
    identity: ManagedFileResourceIdentity,
    mimeType: string,
  ): Promise<ManagedFileToolResult> {
    return journaled({
      callId: input.callId,
      resource,
      identity,
      kind: "managed-image-read",
      extra: { mimeType, maxBytes: imageMaxBytes() },
      produce: async () => {
        await checkPathComponents(root, resource.path);
        if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK)
          throw new Error("safe managed file open is unavailable");
        const handle = await open(
          resource.path,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        try {
          const before = await handle.stat({ bigint: true });
          if (!before.isFile() || !sameResource(resourceIdentity(before), identity))
            throw new Error("managed file changed before read");
          const limit = imageMaxBytes();
          if (before.size > BigInt(limit))
            return {
              result: {
                status: "rejected",
                reason: `image is ${before.size} bytes, over the ${limit}-byte limit (read.imageMaxBytes)`,
              },
            };
          const size = Number(before.size);
          const bytes = Buffer.alloc(size);
          let filled = 0;
          while (filled < size) {
            const { bytesRead } = await handle.read(bytes, filled, size - filled, filled);
            if (bytesRead === 0) break;
            filled += bytesRead;
          }
          const after = await handle.stat({ bigint: true });
          if (
            filled !== size ||
            after.size !== before.size ||
            after.mtimeNs !== before.mtimeNs ||
            !sameResource(resourceIdentity(after), identity)
          )
            throw new Error("managed file changed during read");
          if (!imageMatchesType(bytes, mimeType))
            return {
              result: { status: "rejected", reason: `file is not a valid ${mimeType} image` },
            };
          const summary = {
            status: "completed",
            operation: "read-image",
            path: resource.relativePath,
            mimeType,
            bytes: size,
          } as const;
          return {
            result: { ...summary, data: bytes.toString("base64") },
            // The kept original names the image; its bytes stay in the workspace.
            original: summary,
          };
        } finally {
          await handle.close();
        }
      },
    });
  }

  /** A PDF's text and, per the pdf settings, its page images; a damaged or encrypted file is answered, not thrown. */
  async function pdf(
    input: { readonly callId: string },
    resource: Resource,
    identity: ManagedFileResourceIdentity,
    parts: readonly RangePart[] | undefined,
  ): Promise<ManagedFileToolResult> {
    return journaled({
      callId: input.callId,
      resource,
      identity,
      kind: "managed-pdf-read",
      extra: { parts: JSON.stringify(parts ?? null), maxBytes: imageMaxBytes() },
      produce: async () => {
        await checkPathComponents(root, resource.path);
        if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK)
          throw new Error("safe managed file open is unavailable");
        const handle = await open(
          resource.path,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        try {
          const before = await handle.stat({ bigint: true });
          if (!before.isFile() || !sameResource(resourceIdentity(before), identity))
            throw new Error("managed file changed before read");
          if (before.size > BigInt(PDF_MAX_BYTES))
            return {
              result: {
                status: "rejected",
                reason: `PDF is ${before.size} bytes, over the ${PDF_MAX_BYTES}-byte limit`,
              },
            };
          const bytes = await handle.readFile();
          const after = await handle.stat({ bigint: true });
          if (
            BigInt(bytes.length) !== before.size ||
            after.mtimeNs !== before.mtimeNs ||
            !sameResource(resourceIdentity(after), identity)
          )
            throw new Error("managed file changed during read");
          let read;
          try {
            read = await readPdf(resource.path, bytes, parts, imageMaxBytes());
          } catch (error) {
            if (error instanceof PdfError)
              return { result: { status: "rejected", reason: error.message } };
            throw error;
          }
          const { images, ...summary } = read;
          const kept = {
            status: "completed",
            operation: "read-pdf",
            path: resource.relativePath,
            ...summary,
          } as const;
          return {
            result: images.length === 0 ? kept : { ...kept, images },
            // The kept original holds the text; the page images can be rendered again.
            original: kept,
          };
        } finally {
          await handle.close();
        }
      },
    });
  }

  /**
   * A directory's tree or an image file, when `path` names one; undefined for everything else so
   * the plain file read answers (and refuses) as before.
   */
  async function readSpecial(input: {
    readonly callId: string;
    readonly path: string;
    readonly range?: unknown;
  }): Promise<ManagedFileToolResult | undefined> {
    let { path } = input;
    let parts: readonly RangePart[] | undefined;
    // `a.pdf:3-5` names pages; a file called exactly that is read as written.
    if (/\.pdf:/iu.test(path) && !existsSync(resolve(root, path))) {
      const split = splitSelectors(path);
      if ("error" in split) return { status: "rejected", reason: split.error };
      path = split.path;
      parts = split.range?.parts;
    }
    let resource: Resource;
    try {
      resource =
        path === "." || input.path === "./"
          ? { path: root, relativePath: "." }
          : filePath(root, path);
    } catch {
      return undefined;
    }
    const denied = ctx.deniedRefusal(resource.path);
    if (denied) return denied;
    const stats = await lstat(resource.path, { bigint: true }).catch(() => undefined);
    if (!stats) return undefined;
    const identity = resourceIdentity(stats);
    if (stats.isDirectory() && !stats.isSymbolicLink() && input.range === undefined)
      return directory(input, resource, identity);
    if (stats.isFile() && /\.pdf$/iu.test(resource.path) && input.range === undefined)
      return pdf(input, resource, identity, parts?.length ? parts : undefined);
    const mimeType = imageMimeType(extname(resource.path));
    if (stats.isFile() && mimeType && input.range === undefined)
      return image(input, resource, identity, mimeType);
    return undefined;
  }

  async function glob(input: GlobInput, signal?: AbortSignal): Promise<ManagedFileToolResult> {
    const resource = { path: root, relativePath: "." };
    const identity = resourceIdentity(rootInfo);
    return journaled({
      callId: input.callId,
      resource,
      identity,
      kind: "managed-glob",
      extra: {
        pattern: input.pattern,
        hidden: input.hidden,
        gitignore: input.gitignore,
        limit: input.limit,
        exclusions: excluded(),
      },
      produce: async () => {
        const before = await lstat(root, { bigint: true });
        if (!sameResource(resourceIdentity(before), identity))
          throw new Error("managed root changed before glob");
        const result = await globWorkspace(root, input, excluded(), signal);
        const after = await lstat(root, { bigint: true });
        if (!sameResource(resourceIdentity(after), identity))
          throw new Error("managed root changed during glob");
        return { result };
      },
    });
  }

  return { readSpecial, glob };
}
