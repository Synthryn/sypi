import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";

const MAX_FILE_BYTES = 1_048_576;
const MAX_DIRECTORY_ENTRIES = 500;
const IGNORED_DIRECTORIES = new Set([".git", ".sypi", "node_modules", "dist", "coverage"]);
const SENSITIVE_NAMES = [
  /^\.env(?:\.|$)/i,
  /(?:^|\.)pem$/i,
  /(?:^|\.)key$/i,
  /credentials?/i,
  /secrets?/i,
  /id_(?:rsa|ed25519)/i,
];

export interface FileRow {
  readonly name: string;
  readonly path: string;
  readonly kind: "directory" | "file";
  readonly size?: number;
  readonly modifiedAt: string;
  readonly sensitive: boolean;
}

export interface FileDocument {
  readonly path: string;
  readonly content: string;
  readonly etag: string;
  readonly sensitive: boolean;
}

function safeRoot(cwd: string): string {
  return realpathSync(cwd);
}

function containedPath(cwd: string, input: string, existing: boolean): string {
  const root = safeRoot(cwd);
  const candidate = resolve(root, input);
  const rel = relative(root, candidate);
  if (rel === ".." || rel.startsWith(`..${sep}`)) throw new Error("path leaves the project");
  const checked = existing ? realpathSync(candidate) : realpathSync(dirname(candidate));
  const checkedRel = relative(root, checked);
  if (checkedRel === ".." || checkedRel.startsWith(`..${sep}`)) {
    throw new Error("path resolves outside the project");
  }
  return candidate;
}

export function sensitivePath(path: string): boolean {
  return path
    .split(/[\\/]/)
    .some((segment) => SENSITIVE_NAMES.some((pattern) => pattern.test(segment)));
}

function etag(content: Uint8Array): string {
  return createHash("sha256").update(content).digest("base64url");
}

function decodeText(bytes: Uint8Array): string {
  if (bytes.includes(0)) throw new Error("binary files cannot be opened in the mobile editor");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("binary files cannot be opened in the mobile editor");
  }
}

export function listFiles(cwd: string, directory: string): FileRow[] {
  const full = containedPath(cwd, directory, true);
  return readdirSync(full, { withFileTypes: true })
    .filter((entry) => !IGNORED_DIRECTORIES.has(entry.name))
    .filter((entry) => !entry.isSymbolicLink())
    .flatMap((entry) => {
      const path = relative(safeRoot(cwd), resolve(full, entry.name)).split(sep).join("/");
      const absolute = containedPath(cwd, path, true);
      const stats = lstatSync(absolute);
      if (stats.isSymbolicLink() || (!stats.isDirectory() && !stats.isFile())) return [];
      return [
        {
          name: entry.name,
          path,
          kind: stats.isDirectory() ? "directory" : "file",
          ...(stats.isFile() ? { size: stats.size } : {}),
          modifiedAt: stats.mtime.toISOString(),
          sensitive: sensitivePath(path),
        } satisfies FileRow,
      ];
    })
    .toSorted((left, right) =>
      left.kind === right.kind
        ? left.name.localeCompare(right.name)
        : left.kind === "directory"
          ? -1
          : 1,
    )
    .slice(0, MAX_DIRECTORY_ENTRIES);
}

export function readProjectFile(cwd: string, path: string): FileDocument {
  const full = containedPath(cwd, path, true);
  const bytes = readFileSync(full);
  if (bytes.byteLength > MAX_FILE_BYTES)
    throw new Error("file exceeds the 1 MiB mobile editor limit");
  return {
    path,
    content: decodeText(bytes),
    etag: etag(bytes),
    sensitive: sensitivePath(path),
  };
}

export function writeProjectFile(
  cwd: string,
  path: string,
  content: string,
  expectedEtag: string | undefined,
  acknowledgeSensitive: boolean,
): FileDocument {
  const exists = (() => {
    try {
      lstatSync(resolve(cwd, path));
      return true;
    } catch {
      return false;
    }
  })();
  const full = containedPath(cwd, path, exists);
  if (sensitivePath(path) && !acknowledgeSensitive) {
    throw new Error("sensitive file writes require explicit confirmation");
  }
  if (Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) {
    throw new Error("file exceeds the 1 MiB mobile editor limit");
  }
  if (exists) {
    const current = readProjectFile(cwd, path);
    if (expectedEtag === undefined || current.etag !== expectedEtag) {
      throw new Error("file changed since it was opened");
    }
  } else if (expectedEtag !== undefined) {
    throw new Error("file no longer exists");
  }
  mkdirSync(dirname(full), { recursive: true });
  const temporary = `${full}.${randomUUID()}.tmp`;
  try {
    const mode = exists ? lstatSync(full).mode : 0o644;
    writeFileSync(temporary, content, { encoding: "utf8", flag: "wx", mode });
    renameSync(temporary, full);
    chmodSync(full, mode);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  return readProjectFile(cwd, path);
}

export async function projectDiff(cwd: string, path?: string): Promise<string> {
  const args = ["diff", "--no-ext-diff", "--no-color", "--unified=3"];
  if (path !== undefined && path !== "") {
    containedPath(cwd, path, true);
    args.push("--", path);
  }
  return new Promise((resolvePromise, reject) => {
    execFile(
      "git",
      args,
      { cwd, encoding: "utf8", maxBuffer: 2_000_000 },
      (error, stdout, stderr) => {
        const code =
          error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
        if (/not a git repository/iu.test(stderr)) {
          resolvePromise("");
          return;
        }
        if (error === null || code === 1) {
          resolvePromise(stdout);
          return;
        }
        reject(error);
      },
    );
  });
}
