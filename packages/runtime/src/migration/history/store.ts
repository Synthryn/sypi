import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  sha256Hex,
  type ExecutableReference,
  type HistoryDiagnostic,
  type HistoryFormat,
  type HistoryProduct,
  type ImportedAttachment,
  type ImportedNode,
  type ImportedSession,
  type UnresolvedToolCall,
} from "./model.ts";
import { isRecord } from "../../../../protocol/src/value-guards.ts";
import { accessProblem, makePrivateDirectory } from "../../../../protocol/src/private-access.ts";

/**
 * Durable imported-history store. Each import is a fresh, self-contained namespace of inert
 * records plus content-addressed attachment bytes. Imported records live outside the live
 * conversation journal: they are never admitted into a model request cut, never re-run, and
 * the source files are only ever read.
 */
export interface ImportSource {
  readonly displayName: string;
  readonly bytes: number;
  /** Digest of the exact source bytes; identifies a repeated import of the same file. */
  readonly sha256: string;
}
interface ImportCounts {
  readonly nodes: number;
  readonly branchPoints: number;
  readonly toolCalls: number;
  readonly toolResults: number;
  readonly attachmentsStored: number;
  readonly attachmentsMissing: number;
  readonly attachmentsReferenceOnly: number;
  readonly nonportableMarkers: number;
  readonly unresolvedToolCalls: number;
}
export interface ImportProvenance {
  readonly schemaVersion: 1;
  readonly namespace: string;
  /** The profile the import belongs to: only that profile can read it as `@history/<namespace>`. */
  readonly profileId?: string;
  readonly importedAt: string;
  readonly product: HistoryProduct;
  readonly format: HistoryFormat;
  readonly source: ImportSource;
  readonly sourceSessionId: string | null;
  readonly cwd: string | null;
  readonly startedAt: string | null;
  readonly counts: ImportCounts;
  readonly unresolvedToolCalls: readonly UnresolvedToolCall[];
  readonly executables: readonly ExecutableReference[];
  readonly diagnostics: readonly HistoryDiagnostic[];
  /** Constant statement of the import contract, kept with the data it describes. */
  readonly historicalEffects: "suppressed";
  readonly modelContext: "not-admitted";
}
export interface StoredHistory {
  readonly schemaVersion: 1;
  readonly nodes: readonly ImportedNode[];
  readonly attachments: readonly Omit<ImportedAttachment, "bytes">[];
}
export type PersistOutcome =
  | { readonly status: "imported"; readonly provenance: ImportProvenance }
  | { readonly status: "already-imported"; readonly provenance: ImportProvenance };

const NAMESPACE = /^import-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const MAX_FILE = 128 * 1024 * 1024;

function counts(session: ImportedSession): ImportCounts {
  const children = new Map<string, number>();
  let toolCalls = 0;
  let toolResults = 0;
  let markers = 0;
  for (const node of session.nodes) {
    if (node.parentId !== null) children.set(node.parentId, (children.get(node.parentId) ?? 0) + 1);
    for (const part of node.parts) {
      if (part.kind === "tool-call") toolCalls++;
      else if (part.kind === "tool-result") toolResults++;
      else if (part.kind === "nonportable") markers++;
    }
  }
  const state = (wanted: ImportedAttachment["state"]) =>
    session.attachments.filter((attachment) => attachment.state === wanted).length;
  return {
    nodes: session.nodes.length,
    branchPoints: [...children.values()].filter((count) => count > 1).length,
    toolCalls,
    toolResults,
    attachmentsStored: state("stored"),
    attachmentsMissing: state("missing"),
    attachmentsReferenceOnly: state("reference-only"),
    nonportableMarkers: markers,
    unresolvedToolCalls: session.unresolvedToolCalls.length,
  };
}

export class ImportedHistoryStore {
  readonly root: string;
  constructor(root: string) {
    this.root = root;
  }

  private async ensureRoot(): Promise<void> {
    makePrivateDirectory(this.root);
    const stat = await lstat(this.root);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error("Imported-history root must be a real directory");
    if (accessProblem(this.root, stat, 0o700) !== undefined)
      throw new Error("Imported-history root must be owner-only");
  }

  async list(): Promise<ImportProvenance[]> {
    let names: string[];
    try {
      names = await readdir(this.root);
    } catch {
      return [];
    }
    const result: ImportProvenance[] = [];
    for (const name of names.filter((candidate) => NAMESPACE.test(candidate))) {
      try {
        result.push(await this.provenance(name));
      } catch {
        // An incomplete or foreign directory is not an import.
      }
    }
    return result.toSorted((left, right) => (left.importedAt < right.importedAt ? -1 : 1));
  }

  async provenance(namespace: string): Promise<ImportProvenance> {
    if (!NAMESPACE.test(namespace)) throw new Error("Invalid import namespace");
    const value: unknown = JSON.parse(
      await readFile(join(this.root, namespace, "provenance.json"), "utf8"),
    );
    if (!isRecord(value) || value["schemaVersion"] !== 1 || value["namespace"] !== namespace)
      throw new Error("Unsupported imported-history provenance");
    return value as unknown as ImportProvenance;
  }

  async read(namespace: string): Promise<{ provenance: ImportProvenance; history: StoredHistory }> {
    const provenance = await this.provenance(namespace);
    const value: unknown = JSON.parse(
      await readFile(join(this.root, namespace, "history.json"), "utf8"),
    );
    if (!isRecord(value) || value["schemaVersion"] !== 1)
      throw new Error("Unsupported imported history");
    return { provenance, history: value as unknown as StoredHistory };
  }

  async readAttachment(namespace: string, sha256: string): Promise<Uint8Array> {
    if (!NAMESPACE.test(namespace) || !/^[a-f0-9]{64}$/u.test(sha256))
      throw new Error("Invalid attachment reference");
    const handle = await open(join(this.root, namespace, "attachments", sha256), "r");
    try {
      const bytes = await handle.readFile();
      if (bytes.byteLength > MAX_FILE || sha256Hex(bytes) !== sha256)
        throw new Error("Stored attachment failed its digest check");
      return new Uint8Array(bytes);
    } finally {
      await handle.close();
    }
  }

  async persist(
    session: ImportedSession,
    source: ImportSource,
    now: () => Date = () => new Date(),
    profileId?: string,
  ): Promise<PersistOutcome> {
    await this.ensureRoot();
    const existing = (await this.list()).find(
      (candidate) =>
        candidate.product === session.product &&
        candidate.source.sha256 === source.sha256 &&
        candidate.profileId === profileId,
    );
    if (existing) return { status: "already-imported", provenance: existing };
    const namespace = `import-${randomUUID()}`;
    const provenance: ImportProvenance = {
      schemaVersion: 1,
      namespace,
      ...(profileId === undefined ? {} : { profileId }),
      importedAt: now().toISOString(),
      product: session.product,
      format: session.format,
      source,
      sourceSessionId: session.sourceSessionId,
      cwd: session.cwd,
      startedAt: session.startedAt,
      counts: counts(session),
      unresolvedToolCalls: session.unresolvedToolCalls,
      executables: session.executables,
      diagnostics: session.diagnostics,
      historicalEffects: "suppressed",
      modelContext: "not-admitted",
    };
    const history: StoredHistory = {
      schemaVersion: 1,
      nodes: session.nodes,
      attachments: session.attachments.map(({ bytes: _bytes, ...rest }) => rest),
    };
    const staging = join(this.root, `.staging-${randomUUID()}`);
    await mkdir(join(staging, "attachments"), { recursive: true, mode: 0o700 });
    try {
      const write = (name: string, data: string | Uint8Array) =>
        writeFile(join(staging, name), data, { mode: 0o600, flag: "wx" });
      for (const attachment of session.attachments)
        if (attachment.bytes && attachment.sha256)
          await write(join("attachments", attachment.sha256), attachment.bytes).catch(
            (error: unknown) => {
              // Identical bytes attached twice share one content-addressed file.
              if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
            },
          );
      await write("history.json", JSON.stringify(history));
      await write("provenance.json", `${JSON.stringify(provenance, null, 2)}\n`);
      await rename(staging, join(this.root, namespace));
    } catch (error) {
      await rm(staging, { recursive: true, force: true });
      throw error;
    }
    return { status: "imported", provenance };
  }
}
