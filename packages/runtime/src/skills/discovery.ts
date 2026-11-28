import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { yaml as loadYaml } from "./yaml-lazy.ts";

// Discovery limits are SyPi implementation policy; they are not Skills-format requirements.
export const MAX_SKILL_ROOTS = 32;
export const MAX_SKILL_SELECTIONS = 256;
export const MAX_SKILL_CANDIDATES = 4_096;
export const MAX_SELECTED_SKILL_BYTES = 256 * 1024;
const MAX_FRONTMATTER_BYTES = 16 * 1024;
const MAX_TOTAL_FRONTMATTER_BYTES = 256 * 1024;
const MAX_ALIAS_COUNT = 16;
const SKILL_NAME = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u;

export interface SkillMetadata {
  readonly name: string;
  readonly description: string;
  readonly license?: string;
  readonly compatibility?: string;
  readonly metadata?: Readonly<Record<string, string>>;
  /** Descriptive metadata only; it never grants authority. */
  readonly allowedTools?: string;
}

export interface DiscoveredSkillMetadata {
  readonly metadata: SkillMetadata;
  readonly source: {
    readonly rootDirectory: string;
    readonly skillDirectory: string;
    readonly skillFile: string;
  };
}

export type SkillMetadataDiagnosticReason =
  | "invalid-name"
  | "input-limit"
  | "unavailable-root"
  | "missing-skill"
  | "unsafe-path"
  | "safe-open-unavailable"
  | "missing-frontmatter"
  | "frontmatter-limit"
  | "invalid-metadata"
  | "read-failed";

export interface SkillMetadataDiagnostic {
  readonly rootIndex?: number;
  readonly skillId?: string;
  readonly reason: SkillMetadataDiagnosticReason;
}

export interface DiscoverSkillMetadataInput {
  /** Absolute skill-root paths selected by the caller. */
  readonly declaredRoots: readonly string[];
  /** Effective enabled directory names; omitted names are never inspected. */
  readonly effectiveEnabledSkillIds: readonly string[];
}

export interface DiscoverSkillMetadataResult {
  readonly skills: readonly DiscoveredSkillMetadata[];
  readonly diagnostics: readonly SkillMetadataDiagnostic[];
}

interface PathIdentity {
  readonly path: string;
  readonly device: bigint;
  readonly inode: bigint;
  readonly kind: "directory" | "file";
}

interface SkillRoot {
  readonly path: string;
  readonly identity: PathIdentity;
}

interface FrontmatterBudget {
  remaining: number;
}

type CandidatePaths =
  | { readonly status: "ok"; readonly identities: readonly PathIdentity[] }
  | { readonly status: "missing" | "unsafe" };

export type SkillDocumentInspection =
  | { readonly status: "missing" | "unsafe" }
  | {
      readonly status: "available";
      readonly source: {
        readonly rootDirectory: string;
        readonly skillDirectory: string;
        readonly skillFile: string;
      };
      readonly identity: { readonly device: string; readonly inode: string };
    };

type HeaderResult =
  | { readonly status: "ok"; readonly yaml: string }
  | { readonly status: "missing" | "limit" | "invalid" };

function errorCode(error: unknown): unknown {
  if (error === null || typeof error !== "object") return undefined;
  return Reflect.get(error, "code");
}

function identity(
  path: string,
  info: BigIntStats,
  kind: PathIdentity["kind"],
): PathIdentity | undefined {
  if (info.isSymbolicLink() || (kind === "directory" ? !info.isDirectory() : !info.isFile())) {
    return undefined;
  }
  return { path, device: info.dev, inode: info.ino, kind };
}

function sameIdentity(left: PathIdentity, right: PathIdentity): boolean {
  return (
    left.path === right.path &&
    left.device === right.device &&
    left.inode === right.inode &&
    left.kind === right.kind
  );
}

function sameIdentities(left: readonly PathIdentity[], right: readonly PathIdentity[]): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => {
      const other = right[index];
      return other !== undefined && sameIdentity(item, other);
    })
  );
}

function contained(root: string, target: string): boolean {
  const path = relative(root, target);
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function selectedRoot(path: string): Promise<SkillRoot | undefined> {
  if (!isAbsolute(path)) return undefined;
  const selected = identity(path, await lstat(path, { bigint: true }), "directory");
  if (selected === undefined) return undefined;

  const canonicalPath = await realpath(path);
  const canonical = identity(
    canonicalPath,
    await lstat(canonicalPath, { bigint: true }),
    "directory",
  );
  if (
    canonical === undefined ||
    canonical.device !== selected.device ||
    canonical.inode !== selected.inode
  ) {
    return undefined;
  }
  return { path: canonicalPath, identity: canonical };
}

async function candidatePaths(root: SkillRoot, id: string): Promise<CandidatePaths> {
  const skillDirectory = join(root.path, id);
  const skillFile = join(skillDirectory, "SKILL.md");
  if (!contained(root.path, skillDirectory) || !contained(root.path, skillFile)) {
    return { status: "unsafe" };
  }

  try {
    const rootIdentity = identity(root.path, await lstat(root.path, { bigint: true }), "directory");
    const directoryIdentity = identity(
      skillDirectory,
      await lstat(skillDirectory, { bigint: true }),
      "directory",
    );
    const fileIdentity = identity(skillFile, await lstat(skillFile, { bigint: true }), "file");
    if (
      rootIdentity === undefined ||
      !sameIdentity(rootIdentity, root.identity) ||
      directoryIdentity === undefined ||
      fileIdentity === undefined
    ) {
      return { status: "unsafe" };
    }
    return { status: "ok", identities: [rootIdentity, directoryIdentity, fileIdentity] };
  } catch (error) {
    return errorCode(error) === "ENOENT" ? { status: "missing" } : { status: "unsafe" };
  }
}

/** Checks candidate path identity only; it deliberately reads no document bytes. */
export async function inspectSkillDocument(
  rootPath: string,
  id: string,
): Promise<SkillDocumentInspection> {
  if (!isSkillName(id) || !isAbsolute(rootPath)) return { status: "unsafe" };
  try {
    const rootInfo = await lstat(rootPath, { bigint: true });
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) return { status: "unsafe" };
    const root = await selectedRoot(rootPath);
    if (root === undefined) return { status: "unsafe" };
    const checked = await candidatePaths(root, id);
    if (checked.status === "missing") return { status: "missing" };
    if (checked.status !== "ok") return { status: "unsafe" };
    const skillDirectory = checked.identities[1];
    const skillFile = checked.identities[2];
    if (skillDirectory === undefined || skillFile === undefined) return { status: "unsafe" };
    return {
      status: "available",
      source: {
        rootDirectory: root.path,
        skillDirectory: skillDirectory.path,
        skillFile: skillFile.path,
      },
      identity: { device: String(skillFile.device), inode: String(skillFile.inode) },
    };
  } catch (error) {
    return errorCode(error) === "ENOENT" ? { status: "missing" } : { status: "unsafe" };
  }
}

function safeOpenFlags(): number | undefined {
  const { O_NOFOLLOW, O_NONBLOCK, O_RDONLY } = constants;
  if (!O_NOFOLLOW || !O_NONBLOCK) return undefined;
  return O_RDONLY | O_NOFOLLOW | O_NONBLOCK;
}

function delimiter(bytes: Uint8Array, start: number, end: number): boolean {
  return (
    end - start === 3 &&
    bytes[start] === 0x2d &&
    bytes[start + 1] === 0x2d &&
    bytes[start + 2] === 0x2d
  );
}

async function readFrontmatter(
  file: FileHandle,
  fileSize: bigint,
  budget: FrontmatterBudget,
): Promise<HeaderResult> {
  const bytes = new Uint8Array(Math.min(MAX_FRONTMATTER_BYTES, budget.remaining));
  let length = 0;
  let yamlStart: number | undefined;
  let lineStart = 0;

  while (length < bytes.length) {
    // One-byte ranges stop at the closing delimiter without fetching body bytes.
    const { bytesRead } = await file.read(bytes, length, 1, length);
    if (bytesRead === 0) break;
    length += bytesRead;
    budget.remaining -= bytesRead;

    if (yamlStart === undefined) {
      if (length <= 3 && bytes[length - 1] !== 0x2d) return { status: "invalid" };
      if (length === 4) {
        if (bytes[3] === 0x0a) yamlStart = lineStart = 4;
        else if (bytes[3] !== 0x0d) return { status: "invalid" };
      } else if (length === 5) {
        if (bytes[3] !== 0x0d || bytes[4] !== 0x0a) return { status: "invalid" };
        yamlStart = lineStart = 5;
      }
      continue;
    }

    if (bytes[length - 1] === 0x0a) {
      let lineEnd = length - 1;
      if (lineEnd > lineStart && bytes[lineEnd - 1] === 0x0d) lineEnd -= 1;
      if (delimiter(bytes, lineStart, lineEnd)) {
        try {
          return {
            status: "ok",
            yaml: new TextDecoder("utf-8", { fatal: true }).decode(
              bytes.subarray(yamlStart, lineStart),
            ),
          };
        } catch {
          return { status: "invalid" };
        }
      }
      lineStart = length;
    } else if (BigInt(length) === fileSize && delimiter(bytes, lineStart, length)) {
      try {
        return {
          status: "ok",
          yaml: new TextDecoder("utf-8", { fatal: true }).decode(
            bytes.subarray(yamlStart, lineStart),
          ),
        };
      } catch {
        return { status: "invalid" };
      }
    }
  }

  return { status: length === bytes.length ? "limit" : "missing" };
}

export function isSkillName(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const codePoints = Array.from(value).length;
  return (
    codePoints >= 1 && codePoints <= 64 && value === value.toLowerCase() && SKILL_NAME.test(value)
  );
}

function boundedText(value: unknown, maxCodePoints: number): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    Array.from(value).length <= maxCodePoints
  );
}

function parseSkillMetadata(yaml: string, id: string): SkillMetadata | undefined {
  try {
    const document = loadYaml().parseDocument(yaml, {
      version: "1.2",
      schema: "core",
      uniqueKeys: true,
      strict: true,
      logLevel: "warn",
    });
    // Errors and warnings include unresolved custom tags; neither is safe metadata.
    if (document.errors.length > 0 || document.warnings.length > 0) return undefined;

    const raw: unknown = document.toJS({ mapAsMap: true, maxAliasCount: MAX_ALIAS_COUNT });
    if (document.errors.length > 0 || document.warnings.length > 0 || !(raw instanceof Map)) {
      return undefined;
    }
    const value = raw as Map<unknown, unknown>;

    const name = value.get("name");
    const description = value.get("description");
    if (!isSkillName(name) || name !== id || !boundedText(description, 1_024)) return undefined;

    const licenseValue = value.get("license");
    const compatibilityValue = value.get("compatibility");
    const allowedToolsValue = value.get("allowed-tools");
    if (
      (value.has("license") && typeof licenseValue !== "string") ||
      (value.has("compatibility") && !boundedText(compatibilityValue, 500)) ||
      (value.has("allowed-tools") && typeof allowedToolsValue !== "string")
    ) {
      return undefined;
    }
    const license = typeof licenseValue === "string" ? licenseValue : undefined;
    const compatibility = boundedText(compatibilityValue, 500) ? compatibilityValue : undefined;
    const allowedTools = typeof allowedToolsValue === "string" ? allowedToolsValue : undefined;

    let metadata: Readonly<Record<string, string>> | undefined;
    if (value.has("metadata")) {
      const rawMetadata = value.get("metadata");
      if (!(rawMetadata instanceof Map)) return undefined;
      const entries: [string, string][] = [];
      for (const [key, item] of rawMetadata as Map<unknown, unknown>) {
        if (typeof key !== "string" || typeof item !== "string") return undefined;
        entries.push([key, item]);
      }
      metadata = Object.fromEntries(entries);
    }

    // Unknown frontmatter fields are ignored; only recognized metadata is returned.
    return {
      name,
      description,
      ...(license === undefined ? {} : { license }),
      ...(compatibility === undefined ? {} : { compatibility }),
      ...(metadata === undefined ? {} : { metadata }),
      ...(allowedTools === undefined ? {} : { allowedTools }),
    };
  } catch {
    return undefined;
  }
}

/** Returns only the body from one already-captured document, after validating its metadata. */
export function parseSkillInstructions(document: string, id: string): string | undefined {
  if (!isSkillName(id)) return undefined;

  const lineAt = (start: number) => {
    const newline = document.indexOf("\n", start);
    const rawEnd = newline === -1 ? document.length : newline;
    const hasCarriageReturn = rawEnd > start && document[rawEnd - 1] === "\r";
    return {
      text: document.slice(start, hasCarriageReturn ? rawEnd - 1 : rawEnd),
      next: newline === -1 ? document.length : newline + 1,
      terminated: newline !== -1,
      hasCarriageReturn,
    };
  };

  const opening = lineAt(0);
  if (opening.text !== "---" || !opening.terminated) return undefined;
  let cursor = opening.next;
  while (cursor < document.length) {
    const line = lineAt(cursor);
    const closingAtEof = !line.terminated && !line.hasCarriageReturn;
    if (line.text === "---" && (line.terminated || closingAtEof)) {
      const headerEnd = line.terminated ? line.next : document.length;
      if (Buffer.byteLength(document.slice(0, headerEnd), "utf8") > MAX_FRONTMATTER_BYTES) {
        return undefined;
      }
      return parseSkillMetadata(document.slice(opening.next, cursor), id) === undefined
        ? undefined
        : document.slice(headerEnd);
    }
    if (!line.terminated) break;
    cursor = line.next;
  }
  return undefined;
}

function changedFile(before: BigIntStats, after: BigIntStats): boolean {
  return (
    !after.isFile() ||
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.size !== after.size ||
    before.mtimeNs !== after.mtimeNs ||
    before.ctimeNs !== after.ctimeNs
  );
}

async function discoverOne(
  root: SkillRoot,
  rootIndex: number,
  id: string,
  budget: FrontmatterBudget,
): Promise<DiscoveredSkillMetadata | SkillMetadataDiagnostic> {
  const checked = await candidatePaths(root, id);
  if (checked.status !== "ok") {
    return {
      rootIndex,
      skillId: id,
      reason: checked.status === "missing" ? "missing-skill" : "unsafe-path",
    };
  }
  const filePath = checked.identities[2]?.path;
  const skillDirectory = checked.identities[1]?.path;
  if (filePath === undefined || skillDirectory === undefined) {
    return { rootIndex, skillId: id, reason: "unsafe-path" };
  }

  const flags = safeOpenFlags();
  if (flags === undefined) return { rootIndex, skillId: id, reason: "safe-open-unavailable" };

  let file: FileHandle | undefined;
  try {
    file = await open(filePath, flags);
    const before = await file.stat({ bigint: true });
    const expectedFile = checked.identities[2];
    if (
      expectedFile === undefined ||
      !before.isFile() ||
      before.dev !== expectedFile.device ||
      before.ino !== expectedFile.inode
    ) {
      return { rootIndex, skillId: id, reason: "unsafe-path" };
    }

    const afterOpen = await candidatePaths(root, id);
    if (afterOpen.status !== "ok" || !sameIdentities(checked.identities, afterOpen.identities)) {
      return { rootIndex, skillId: id, reason: "unsafe-path" };
    }

    const header = await readFrontmatter(file, before.size, budget);
    if (header.status !== "ok") {
      return {
        rootIndex,
        skillId: id,
        reason:
          header.status === "limit"
            ? "frontmatter-limit"
            : header.status === "missing"
              ? "missing-frontmatter"
              : "invalid-metadata",
      };
    }

    const afterRead = await file.stat({ bigint: true });
    const afterPaths = await candidatePaths(root, id);
    if (
      changedFile(before, afterRead) ||
      afterPaths.status !== "ok" ||
      !sameIdentities(checked.identities, afterPaths.identities)
    ) {
      return { rootIndex, skillId: id, reason: "unsafe-path" };
    }

    const metadata = parseSkillMetadata(header.yaml, id);
    if (metadata === undefined) return { rootIndex, skillId: id, reason: "invalid-metadata" };
    return {
      metadata,
      source: { rootDirectory: root.path, skillDirectory, skillFile: filePath },
    };
  } catch (error) {
    const code = errorCode(error);
    return {
      rootIndex,
      skillId: id,
      reason:
        code === "ELOOP" ? "unsafe-path" : code === "ENOENT" ? "missing-skill" : "read-failed",
    };
  } finally {
    await file?.close();
  }
}

function diagnostic(reason: SkillMetadataDiagnosticReason): SkillMetadataDiagnostic {
  return { reason };
}

export async function discoverSkillMetadata(
  input: DiscoverSkillMetadataInput,
): Promise<DiscoverSkillMetadataResult> {
  if (
    !Array.isArray(input.declaredRoots) ||
    !Array.isArray(input.effectiveEnabledSkillIds) ||
    input.declaredRoots.length > MAX_SKILL_ROOTS ||
    input.effectiveEnabledSkillIds.length > MAX_SKILL_SELECTIONS ||
    input.declaredRoots.length * input.effectiveEnabledSkillIds.length > MAX_SKILL_CANDIDATES
  ) {
    return { skills: [], diagnostics: [diagnostic("input-limit")] };
  }

  const skills: DiscoveredSkillMetadata[] = [];
  const diagnostics: SkillMetadataDiagnostic[] = [];
  const declaredRoots = [...input.declaredRoots];
  const ids = [...new Set(input.effectiveEnabledSkillIds)];
  const validIds = new Set<string>();
  for (const id of ids) {
    if (!isSkillName(id)) diagnostics.push(diagnostic("invalid-name"));
    else validIds.add(id);
  }
  if (validIds.size === 0) return { skills, diagnostics };

  const seenRoots = new Set<string>();
  const budget = { remaining: MAX_TOTAL_FRONTMATTER_BYTES };
  for (const [rootIndex, declaredRoot] of declaredRoots.entries()) {
    let root: SkillRoot | undefined;
    try {
      root = await selectedRoot(declaredRoot);
    } catch {
      root = undefined;
    }
    if (root === undefined) {
      for (const id of validIds) {
        diagnostics.push({ rootIndex, skillId: id, reason: "unavailable-root" });
      }
      continue;
    }
    if (seenRoots.has(root.path)) continue;
    seenRoots.add(root.path);

    for (const id of validIds) {
      if (budget.remaining === 0) {
        diagnostics.push({ rootIndex, skillId: id, reason: "input-limit" });
        return { skills, diagnostics };
      }
      try {
        const result = await discoverOne(root, rootIndex, id, budget);
        if ("metadata" in result) skills.push(result);
        else diagnostics.push(result);
      } catch {
        diagnostics.push({ rootIndex, skillId: id, reason: "read-failed" });
      }
    }
  }
  return { skills, diagnostics };
}
