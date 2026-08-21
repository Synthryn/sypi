/**
 * spec/manifest.json contains the schema, parsing, and tree-local checks (coverage,
 * hash freshness, editorial-relock chains). Pure: no git, no process exit, no
 * output. `scripts/check-spec.ts` drives it and owns every side effect.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** File in `spec/` that documents the directory rather than stating a contract. */
export const SPEC_README = "README.md";

export const MANIFEST_PATH = "spec/manifest.json";

export type SpecCompat = "compatible" | "breaking";
export type SpecStatus = "stable" | "provisional";

/**
 * One audited editorial re-lock: a byte change that carried no normative
 * change, so the revision held and only the hash moved. Scoped to the
 * revision it happened within, because a revision bump moves the hash too.
 */
export interface EditorialRelock {
  readonly revision: number;
  readonly from: string;
  readonly to: string;
  readonly reason: string;
}

export interface SpecFileRecord {
  readonly revision: number;
  readonly hash: string;
  /** How the last `revision` bump was classified; drives the release gate. */
  readonly compat: SpecCompat;
  readonly status: SpecStatus;
  readonly editorial: readonly EditorialRelock[];
}

export interface SpecManifest {
  /** `major.minor` identifies the immutable spec set this manifest describes. */
  readonly specSet: string;
  /** `major.minor` identifies the extension API line coupled to the product. */
  readonly extensionApi: string;
  readonly files: Readonly<Record<string, SpecFileRecord>>;
}

export interface Problem {
  readonly scope: string;
  readonly message: string;
}

export class SpecManifestError extends Error {
  public override readonly name = "SpecManifestError";
}

const TWO_PART = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const SHA256 = /^sha256:[0-9a-f]{64}$/u;

export function hashBytes(bytes: string): string {
  return `sha256:${createHash("sha256").update(bytes, "utf8").digest("hex")}`;
}

export function hashSpecFile(root: string, name: string): string {
  return hashBytes(readFileSync(join(root, "spec", name), "utf8"));
}

/** Normative spec files on disk, sorted; the README is documentation, not a contract. */
export function listSpecFiles(root: string): string[] {
  const specRoot = join(root, "spec");
  const markdown = readdirSync(specRoot)
    .filter((n) => n.endsWith(".md") && n !== SPEC_README)
    .map((n) => n);
  const contracts = listContractManifests(specRoot);
  const sytuiCorpus = listSytuiCorpus(specRoot);
  return [...new Set([...markdown, ...contracts, ...sytuiCorpus])].toSorted();
}

/**
 * SyTUI publishes a nested contract manifest plus the corpus it names. Keep
 * every nested byte in the root inventory so release comparison cannot treat
 * a changed fixture or schema as an untracked implementation detail.
 */
function listSytuiCorpus(specRoot: string, relative = "sytui"): string[] {
  const directory = join(specRoot, relative);
  if (!existsSync(directory)) return [];
  const entries = readdirSync(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const child = `${relative}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...listSytuiCorpus(specRoot, child));
    } else if (entry.isFile()) {
      files.push(child);
    }
  }
  return files;
}

function listContractManifests(specRoot: string, relative = ""): string[] {
  const directory = join(specRoot, relative);
  const entries = readdirSync(directory, { withFileTypes: true });
  const manifests: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const child = relative === "" ? entry.name : `${relative}/${entry.name}`;
    if (relative === "" && entry.name === "manifest.json") continue;
    if (entry.isDirectory()) {
      if (entry.name !== "schemas") manifests.push(...listContractManifests(specRoot, child));
      continue;
    }
    if (entry.name === "manifest.json" && existsSync(join(specRoot, child))) {
      manifests.push(child);
    }
  }
  return manifests;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function requireTwoPart(value: unknown, field: string): string {
  if (typeof value !== "string" || !TWO_PART.test(value)) {
    throw new SpecManifestError(
      `${MANIFEST_PATH}: "${field}" must be "major.minor", got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function parseEditorial(raw: unknown, file: string): EditorialRelock[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new SpecManifestError(`${MANIFEST_PATH}: files["${file}"].editorial must be an array`);
  }
  return raw.map((entry, i) => {
    const where = `files["${file}"].editorial[${i}]`;
    if (!isObject(entry)) {
      throw new SpecManifestError(`${MANIFEST_PATH}: ${where} must be an object`);
    }
    const revision = entry["revision"];
    const from = entry["from"];
    const to = entry["to"];
    const reason = entry["reason"];
    if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1) {
      throw new SpecManifestError(`${MANIFEST_PATH}: ${where}.revision must be a positive integer`);
    }
    if (typeof from !== "string" || !SHA256.test(from)) {
      throw new SpecManifestError(`${MANIFEST_PATH}: ${where}.from must be a sha256 digest`);
    }
    if (typeof to !== "string" || !SHA256.test(to)) {
      throw new SpecManifestError(`${MANIFEST_PATH}: ${where}.to must be a sha256 digest`);
    }
    if (typeof reason !== "string" || reason.trim() === "") {
      throw new SpecManifestError(
        `${MANIFEST_PATH}: ${where}.reason is mandatory — an unexplained re-lock is not auditable`,
      );
    }
    return { revision, from, to, reason };
  });
}

function parseRecord(raw: unknown, file: string): SpecFileRecord {
  if (!isObject(raw)) {
    throw new SpecManifestError(`${MANIFEST_PATH}: files["${file}"] must be an object`);
  }
  const revision = raw["revision"];
  const hash = raw["hash"];
  const compat = raw["compat"];
  const status = raw["status"];
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1) {
    throw new SpecManifestError(
      `${MANIFEST_PATH}: files["${file}"].revision must be a positive integer`,
    );
  }
  if (typeof hash !== "string" || !SHA256.test(hash)) {
    throw new SpecManifestError(`${MANIFEST_PATH}: files["${file}"].hash must be a sha256 digest`);
  }
  if (compat !== "compatible" && compat !== "breaking") {
    throw new SpecManifestError(
      `${MANIFEST_PATH}: files["${file}"].compat must be "compatible" or "breaking"`,
    );
  }
  if (status !== "stable" && status !== "provisional") {
    throw new SpecManifestError(
      `${MANIFEST_PATH}: files["${file}"].status must be "stable" or "provisional"`,
    );
  }
  return { revision, hash, compat, status, editorial: parseEditorial(raw["editorial"], file) };
}

export function parseManifest(text: string): SpecManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new SpecManifestError(`${MANIFEST_PATH}: not valid JSON — ${(err as Error).message}`);
  }
  if (!isObject(raw)) {
    throw new SpecManifestError(`${MANIFEST_PATH}: top level must be an object`);
  }
  const filesRaw = raw["files"];
  if (!isObject(filesRaw)) {
    throw new SpecManifestError(`${MANIFEST_PATH}: "files" must be an object`);
  }
  const files: Record<string, SpecFileRecord> = {};
  for (const name of Object.keys(filesRaw).toSorted()) {
    files[name] = parseRecord(filesRaw[name], name);
  }
  return {
    specSet: requireTwoPart(raw["specSet"], "specSet"),
    extensionApi: requireTwoPart(raw["extensionApi"], "extensionApi"),
    files,
  };
}

export function readManifest(root: string): SpecManifest {
  return parseManifest(readFileSync(join(root, MANIFEST_PATH), "utf8"));
}

/** Every normative file has a record and every record has a file. */
export function checkCoverage(manifest: SpecManifest, onDisk: readonly string[]): Problem[] {
  const problems: Problem[] = [];
  const recorded = new Set(Object.keys(manifest.files));
  for (const name of onDisk) {
    if (!recorded.has(name)) {
      problems.push({
        scope: "coverage",
        message: `spec/${name} has no manifest record — add one, or move the file out of spec/ if it states no contract`,
      });
    }
  }
  for (const name of recorded) {
    if (!onDisk.includes(name)) {
      problems.push({
        scope: "coverage",
        message: `manifest records spec/${name} but the file is missing — removing a spec file is a breaking change, not a deletion`,
      });
    }
  }
  return problems;
}

/**
 * Recorded hash matches the bytes on disk. A stale hash means an edit landed
 * without a revision decision or an audited editorial re-lock.
 */
export function checkHashFreshness(
  root: string,
  manifest: SpecManifest,
  onDisk: readonly string[],
): Problem[] {
  const problems: Problem[] = [];
  for (const [name, record] of Object.entries(manifest.files)) {
    if (!onDisk.includes(name)) continue;
    const actual = hashSpecFile(root, name);
    if (actual !== record.hash) {
      problems.push({
        scope: "hash",
        message: `spec/${name} changed but its manifest hash is stale — bump the revision, or re-lock editorially with a stated reason`,
      });
    }
  }
  return problems;
}

/**
 * The audit trail must be a contiguous chain within the current revision,
 * ending at the file's current hash. A gap would let a normative edit hide
 * inside an entry that claims to be editorial.
 */
export function checkEditorialChains(manifest: SpecManifest): Problem[] {
  const problems: Problem[] = [];
  for (const [name, record] of Object.entries(manifest.files)) {
    const scope = "editorial";
    for (const entry of record.editorial) {
      if (entry.revision > record.revision) {
        problems.push({
          scope,
          message:
            `spec/${name}: re-lock recorded against revision ${entry.revision}, past the current revision ${record.revision}` +
            " — move the re-lock into the current revision or bump the revision",
        });
      }
      if (entry.from === entry.to) {
        problems.push({
          scope,
          message:
            `spec/${name}: re-lock at revision ${entry.revision} records no byte change` +
            " — remove the entry or record the actual hashes",
        });
      }
    }
    const current = record.editorial.filter((e) => e.revision === record.revision);
    if (current.length === 0) continue;
    for (let i = 1; i < current.length; i += 1) {
      const prev = current[i - 1];
      const here = current[i];
      if (prev === undefined || here === undefined) continue;
      if (here.from !== prev.to) {
        problems.push({
          scope,
          message:
            `spec/${name}: re-lock chain broken at entry ${i} — "from" does not continue the previous "to"` +
            ` — set "from" to the previous entry's "to"`,
        });
      }
    }
    const last = current[current.length - 1];
    if (last !== undefined && last.to !== record.hash) {
      problems.push({
        scope,
        message: `spec/${name}: last re-lock ends at a hash that is no longer the recorded one — re-lock again or bump the revision`,
      });
    }
  }
  return problems;
}
