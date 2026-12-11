import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isRecord } from "../../../protocol/src/value-guards.ts";
import { isSecretFile } from "../redaction/secret-files.ts";
import type { Redactor } from "../redaction/redactor.ts";
import { decodeToolCard } from "../storage/conversation.ts";
import type { PackedRecord, PackedSubmission } from "../storage/session-pack.ts";
import { storedAttachments } from "./stored-attachments.ts";

/**
 * A session pack is one plain tar: `manifest.json`, `session.json` (the completed turns, secrets
 * masked) and, under `files/`, snapshots of the workspace files the turns attached. It carries
 * no credential, account, provider state or id of its source's runtime.
 */
export const PACK_FORMAT = "sypi-session-pack";
export const PACK_VERSION = 2;
/** Version 1 folded each turn's tool rounds into one assistant message; it still opens. */
const FOLDED_VERSION = 1;

/** Paths whose content never enters a pack, besides the user's own secret-file globs. */
export const CREDENTIAL_GLOBS: readonly string[] = [
  ".env*",
  "*.env",
  ".npmrc",
  ".netrc",
  ".git-credentials",
  "auth.json",
  "credentials",
  "credentials.*",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "id_rsa*",
  "id_ed25519*",
  "id_ecdsa*",
  ".ssh/**",
  ".aws/**",
  ".gnupg/**",
];

const MAX_ENTRIES = 5_000;
const OMITTED = "[omitted: credential file]";

export interface PackFileEntry {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface PackManifest {
  readonly format: typeof PACK_FORMAT;
  readonly version: typeof PACK_VERSION;
  readonly sourceSessionId: string;
  readonly title: string | null;
  /** The profile's name only: never its settings, grants or credentials. */
  readonly profile: string;
  readonly createdAt: string;
  readonly turns: number;
  readonly messages: number;
  readonly files: readonly PackFileEntry[];
  /** Files that were referenced but left out, with why. */
  readonly skipped: readonly { readonly path: string; readonly reason: string }[];
  /** Hash of `session.json`. */
  readonly sessionSha256: string;
}

const sha = (data: Uint8Array | string): string => createHash("sha256").update(data).digest("hex");

// --- tar -------------------------------------------------------------------------------------

function octal(value: number, width: number): string {
  return `${value.toString(8).padStart(width - 1, "0")}\0`;
}

function field(text: string, width: number): Buffer {
  const out = Buffer.alloc(width);
  out.write(text, "utf8");
  return out;
}

/** Splits a path into the ustar `prefix` and `name` fields, or `undefined` when it is too long. */
function splitName(path: string): { name: string; prefix: string } | undefined {
  if (Buffer.byteLength(path) <= 100) return { name: path, prefix: "" };
  for (let at = path.indexOf("/"); at !== -1; at = path.indexOf("/", at + 1)) {
    const prefix = path.slice(0, at);
    const name = path.slice(at + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return { name, prefix };
  }
  return undefined;
}

export function tarEntry(path: string, data: Uint8Array, mtime: number): Buffer[] {
  const split = splitName(path);
  if (split === undefined) throw new Error(`pack path is too long: ${path}`);
  const header = Buffer.alloc(512);
  field(split.name, 100).copy(header, 0);
  field(octal(0o644, 8), 8).copy(header, 100);
  field(octal(0, 8), 8).copy(header, 108);
  field(octal(0, 8), 8).copy(header, 116);
  field(octal(data.length, 12), 12).copy(header, 124);
  field(octal(mtime, 12), 12).copy(header, 136);
  header.fill(0x20, 148, 156);
  header.write("0", 156);
  header.write("ustar\0", 257);
  header.write("00", 263);
  field(split.prefix, 155).copy(header, 345);
  let sum = 0;
  for (const byte of header) sum += byte;
  field(`${sum.toString(8).padStart(6, "0")}\0 `, 8).copy(header, 148);
  const padding = Buffer.alloc((512 - (data.length % 512)) % 512);
  return [header, Buffer.from(data), padding];
}

export function tarEnd(): Buffer {
  return Buffer.alloc(1024);
}

function readField(block: Buffer, from: number, width: number): string {
  const raw = block.subarray(from, from + width);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? width : end).toString("utf8");
}

/** The regular files of a tar, in order; any other kind of entry, or a damaged header, throws. */
export function readTar(
  bytes: Uint8Array,
  limits: { entries: number; bytes: number },
): Map<string, Buffer> {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const files = new Map<string, Buffer>();
  let total = 0;
  let at = 0;
  for (;;) {
    if (at + 512 > data.length) throw new Error("the pack is cut short");
    const block = data.subarray(at, at + 512);
    if (block.every((byte) => byte === 0)) return files;
    let sum = 0;
    for (let index = 0; index < 512; index++)
      sum += index >= 148 && index < 156 ? 0x20 : (block[index] as number);
    if (Number.parseInt(readField(block, 148, 8).trim(), 8) !== sum)
      throw new Error("the pack has a damaged entry header");
    const flag = String.fromCharCode(block[156] as number);
    if (flag !== "0" && flag !== "\0") throw new Error("the pack holds something other than files");
    const size = Number.parseInt(readField(block, 124, 12).trim(), 8);
    if (!Number.isSafeInteger(size) || size < 0) throw new Error("the pack has a damaged size");
    total += size;
    if (total > limits.bytes) throw new Error("the pack is larger than the size limit");
    if (files.size >= limits.entries) throw new Error("the pack holds too many files");
    const prefix = readField(block, 345, 155);
    const name = readField(block, 0, 100);
    const path = prefix === "" ? name : `${prefix}/${name}`;
    const end = at + 512 + size;
    if (end > data.length) throw new Error("the pack is cut short");
    if (files.has(path)) throw new Error("the pack lists a file twice");
    files.set(path, data.subarray(at + 512, end));
    at = at + 512 + Math.ceil(size / 512) * 512;
  }
}

// --- building --------------------------------------------------------------------------------

export interface BuildPackInput {
  readonly sourceSessionId: string;
  readonly title: string | null;
  readonly profileName: string;
  readonly submissions: readonly PackedSubmission[];
  readonly redactor: Redactor;
  readonly workspace: string;
  /** Places whose files are never packed (the runtime's own state, the settings home). */
  readonly privateRoots: readonly string[];
  readonly secretFiles: readonly string[];
  readonly includeFiles: boolean;
  readonly maxBytes: number;
  readonly now: Date;
}

export interface BuiltPack {
  readonly bytes: Buffer;
  readonly manifest: PackManifest;
}

function maskStrings(redactor: Redactor, value: unknown): unknown {
  if (typeof value === "string") return redactor.forExport(value);
  if (Array.isArray(value)) return value.map((item) => maskStrings(redactor, item));
  if (isRecord(value))
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, maskStrings(redactor, item)]),
    );
  return value;
}

/** Whether `path` (workspace-relative or absolute) must never be packed. */
export function isCredentialPath(
  path: string,
  secretFiles: readonly string[],
  privateRoots: readonly string[],
): boolean {
  const flat = path.replaceAll("\\", "/");
  if (isSecretFile(flat, [...CREDENTIAL_GLOBS, ...secretFiles])) return true;
  return privateRoots.some((root) => {
    const inside = relative(root, path);
    return inside === "" || (!inside.startsWith("..") && !isAbsolute(inside));
  });
}

function userText(record: PackedRecord): string | undefined {
  if (record.kind !== "user-message") return undefined;
  try {
    const parsed: unknown = JSON.parse(record.contentJson);
    if (typeof parsed === "string") return parsed;
    return isRecord(parsed) && typeof parsed["text"] === "string" ? parsed["text"] : undefined;
  } catch {
    return undefined;
  }
}

/** String `path` values of a tool result: the file a read or edit targeted. */
function resultPaths(contentJson: string): string[] {
  const found: string[] = [];
  const walk = (value: unknown, depth: number): void => {
    if (depth > 3) return;
    if (Array.isArray(value)) for (const item of value) walk(item, depth + 1);
    else if (isRecord(value))
      for (const [key, item] of Object.entries(value))
        if (key === "path" && typeof item === "string" && item !== "") found.push(item);
        else walk(item, depth + 1);
  };
  try {
    walk(JSON.parse(contentJson), 0);
  } catch {
    // Not JSON: names no file.
  }
  return found;
}

/** The workspace paths the turns referenced: files attached to a message and read or edited targets, once each. */
function referencedPaths(submissions: readonly PackedSubmission[]): string[] {
  const seen = new Set<string>();
  for (const { records } of submissions)
    for (const record of records) {
      if (record.kind === "tool-result")
        for (const path of resultPaths(record.contentJson)) seen.add(path);
      const text = userText(record);
      if (text === undefined) continue;
      for (const attachment of storedAttachments(text))
        if (attachment.kind !== "image") seen.add(attachment.path);
    }
  return [...seen];
}

const physical = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

export function buildPack(input: BuildPackInput): BuiltPack {
  const { redactor } = input;
  const attached = referencedPaths(input.submissions);
  // Links are followed, so a file named `notes.txt` that is a link to `.env` is refused as `.env`.
  const privateRoots = input.privateRoots.map(physical);
  const refused = new Set(
    attached.filter((path) => {
      const lexical = resolve(input.workspace, path);
      return [lexical, physical(lexical)].some((one) =>
        isCredentialPath(one, input.secretFiles, privateRoots),
      );
    }),
  );
  const masked: PackedSubmission[] = input.submissions.map(({ records, cards }) => {
    // Every round is kept, so the copy draws as the source did. A tool result carries the card
    // its call showed in place of the provider's private call state, which stays with the
    // account that made it, as do signatures and encrypted reasoning.
    const kept: PackedRecord[] = [];
    for (const record of records) {
      let json: unknown;
      try {
        json = JSON.parse(record.contentJson);
      } catch {
        json = record.contentJson;
      }
      // A credential file attached to a message keeps its name there, never its content.
      const text = userText(record);
      if (text !== undefined && refused.size > 0) {
        let hidden = text;
        for (const attachment of storedAttachments(text))
          if (attachment.kind === "file" && refused.has(attachment.path) && attachment.text !== "")
            hidden = hidden.replaceAll(attachment.text.replaceAll("</", "<\\/"), OMITTED);
        json = typeof json === "string" ? hidden : { ...(json as object), text: hidden };
      }
      // A tool result that read or wrote a credential file keeps nothing of it.
      const secret =
        record.kind === "tool-result" &&
        resultPaths(record.contentJson).some((path) => refused.has(path));
      if (secret) json = { omitted: OMITTED };
      json = maskStrings(redactor, json);
      const card =
        record.kind === "tool-result" && record.effectId !== null
          ? cards?.get(record.effectId)
          : undefined;
      kept.push({
        ...record,
        contentJson: JSON.stringify(json),
        // A card needs a provider beside it to be stored; a result made without one names none.
        providerId:
          card === undefined || record.providerId !== null ? record.providerId : "imported",
        opaqueJson:
          card === undefined
            ? null
            : JSON.stringify(
                maskStrings(
                  redactor,
                  secret ? { status: card.status, tool: card.tool, content: OMITTED } : card,
                ),
              ),
      });
    }
    return { records: kept };
  });
  const session = Buffer.from(JSON.stringify({ submissions: masked }), "utf8");

  const files: { entry: PackFileEntry; data: Buffer }[] = [];
  const skipped: { path: string; reason: string }[] = [];
  const root = realpathSync(input.workspace);
  for (const path of attached) {
    if (!input.includeFiles) break;
    if (refused.has(path)) {
      skipped.push({ path, reason: "credential file" });
      continue;
    }
    const absolute = resolve(input.workspace, path);
    let real: string;
    try {
      real = realpathSync(absolute);
    } catch {
      skipped.push({ path, reason: "not found" });
      continue;
    }
    const inside = relative(root, real);
    if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
      skipped.push({ path, reason: "outside the workspace" });
      continue;
    }
    // The resolved target is checked too: a link named `notes.txt` must not reach a credential.
    if (isCredentialPath(real, input.secretFiles, privateRoots)) {
      skipped.push({ path, reason: "credential file" });
      continue;
    }
    if (!lstatSync(real).isFile()) {
      skipped.push({ path, reason: "not a regular file" });
      continue;
    }
    const bytes = readFileSync(real);
    // Binary files cannot be masked as text, so only text is packed.
    if (bytes.includes(0)) {
      skipped.push({ path, reason: "binary file" });
      continue;
    }
    const text = Buffer.from(redactor.forExport(bytes.toString("utf8"), inside), "utf8");
    const stored = inside.split(sep).join("/");
    if (splitName(`files/${stored}`) === undefined) {
      skipped.push({ path, reason: "path too long" });
      continue;
    }
    files.push({
      entry: { path: stored, sha256: sha(text), bytes: text.length },
      data: text,
    });
  }

  const manifest = (): PackManifest => ({
    format: PACK_FORMAT,
    version: PACK_VERSION,
    sourceSessionId: input.sourceSessionId,
    title: input.title === null ? null : redactor.forExport(input.title),
    profile: input.profileName,
    createdAt: input.now.toISOString(),
    turns: masked.length,
    messages: masked.reduce((sum, turn) => sum + turn.records.length, 0),
    files: files.map((file) => file.entry),
    skipped,
    sessionSha256: sha(session),
  });
  const mtime = Math.floor(input.now.getTime() / 1000);
  const assemble = (): Buffer =>
    Buffer.concat([
      ...tarEntry("manifest.json", Buffer.from(JSON.stringify(manifest(), null, 2)), mtime),
      ...tarEntry("session.json", session, mtime),
      ...files.flatMap((file) => tarEntry(`files/${file.entry.path}`, file.data, mtime)),
      tarEnd(),
    ]);
  // The limit is the size of the pack file itself, the same measure `unpack` checks.
  let bytes = assemble();
  while (bytes.length > input.maxBytes && files.length > 0) {
    const dropped = files.pop() as (typeof files)[number];
    skipped.push({ path: dropped.entry.path, reason: "over the pack size limit" });
    bytes = assemble();
  }
  if (bytes.length > input.maxBytes)
    throw new Error("the conversation is over the pack size limit");
  return { bytes, manifest: manifest() };
}

// --- reading ---------------------------------------------------------------------------------

export interface ReadPack {
  readonly manifest: PackManifest;
  readonly submissions: readonly PackedSubmission[];
  readonly files: ReadonlyMap<string, Buffer>;
}

const KINDS = new Set(["user-message", "assistant-message", "tool-result"]);
const bounded = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;

function safeRelative(path: string): boolean {
  if (path === "" || path.length > 400 || path.includes("\0") || path.includes("\\")) return false;
  if (path.startsWith("/")) return false;
  return path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

function parseRecord(value: unknown, version: number): PackedRecord {
  if (!isRecord(value) || !KINDS.has(String(value["kind"]))) throw new Error("a record is damaged");
  const kind = value["kind"] as PackedRecord["kind"];
  const { recordId, effectId, contentJson, providerId, opaqueJson } = value;
  const result = kind === "tool-result";
  if (
    !bounded(recordId, 256) ||
    typeof contentJson !== "string" ||
    (result ? version === FOLDED_VERSION || !bounded(effectId, 256) : effectId !== null)
  )
    throw new Error("a record is damaged");
  try {
    JSON.parse(contentJson);
  } catch {
    throw new Error("a record is damaged");
  }
  if (
    kind === "assistant-message"
      ? !bounded(providerId, 256)
      : kind === "user-message"
        ? providerId !== null
        : providerId !== null && !bounded(providerId, 256)
  )
    throw new Error("a record is damaged");
  // Only a tool result carries anything in the provider slot: its card, never provider state.
  let card: string | null = null;
  if (result && opaqueJson !== null && opaqueJson !== undefined) {
    let parsed: unknown;
    try {
      parsed = typeof opaqueJson === "string" ? JSON.parse(opaqueJson) : undefined;
    } catch {
      parsed = undefined;
    }
    if (providerId === null || decodeToolCard(parsed) === undefined)
      throw new Error("a record is damaged");
    card = opaqueJson as string;
  }
  return {
    recordId,
    kind,
    effectId: result ? (effectId as string) : null,
    contentJson,
    providerId: providerId as string | null,
    opaqueJson: card,
  };
}

/** Parses and verifies a pack; anything that is not exactly what `buildPack` writes throws. */
export function readPack(bytes: Uint8Array, maxBytes: number): ReadPack {
  const entries = readTar(bytes, { entries: MAX_ENTRIES, bytes: maxBytes });
  const manifestBytes = entries.get("manifest.json");
  const sessionBytes = entries.get("session.json");
  if (manifestBytes === undefined || sessionBytes === undefined)
    throw new Error("this is not a session pack");
  let manifest: unknown;
  let session: unknown;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8"));
    session = JSON.parse(sessionBytes.toString("utf8"));
  } catch {
    throw new Error("this is not a session pack");
  }
  if (!isRecord(manifest) || manifest["format"] !== PACK_FORMAT)
    throw new Error("this is not a session pack");
  const version = manifest["version"];
  if (version !== PACK_VERSION && version !== FOLDED_VERSION)
    throw new Error("this pack was made by a newer SyPi; update to open it");
  if (
    !bounded(manifest["sourceSessionId"], 256) ||
    !bounded(manifest["profile"], 256) ||
    typeof manifest["createdAt"] !== "string" ||
    !(manifest["title"] === null || typeof manifest["title"] === "string") ||
    manifest["sessionSha256"] !== sha(sessionBytes) ||
    !Array.isArray(manifest["files"]) ||
    !Array.isArray(manifest["skipped"])
  )
    throw new Error("the pack's manifest does not match its content");
  const files = new Map<string, Buffer>();
  const listed: PackFileEntry[] = [];
  for (const item of manifest["files"] as unknown[]) {
    if (!isRecord(item) || typeof item["path"] !== "string" || !safeRelative(item["path"]))
      throw new Error("the pack lists an unsafe file path");
    const data = entries.get(`files/${item["path"]}`);
    if (data === undefined || item["sha256"] !== sha(data) || item["bytes"] !== data.length)
      throw new Error(`the pack's file ${item["path"]} does not match its manifest`);
    files.set(item["path"], data);
    listed.push({ path: item["path"], sha256: item["sha256"], bytes: data.length });
  }
  for (const name of entries.keys())
    if (
      name !== "manifest.json" &&
      name !== "session.json" &&
      !(name.startsWith("files/") && files.has(name.slice(6)))
    )
      throw new Error(`the pack holds an unlisted file: ${name}`);
  // Two files may not share a place on disk: a name twice (any case) or a file that is also a folder.
  const placed = new Set<string>();
  for (const path of files.keys()) {
    const key = path.toLowerCase();
    if (placed.has(key)) throw new Error(`the pack lists ${path} twice`);
    placed.add(key);
  }
  for (const path of placed)
    for (let at = path.indexOf("/"); at !== -1; at = path.indexOf("/", at + 1))
      if (placed.has(path.slice(0, at)))
        throw new Error("the pack lists a file that is also a folder");
  if (!isRecord(session) || !Array.isArray(session["submissions"]))
    throw new Error("the pack's conversation is damaged");
  const submissions = (session["submissions"] as unknown[]).map((turn): PackedSubmission => {
    if (!isRecord(turn) || !Array.isArray(turn["records"]) || turn["records"].length === 0)
      throw new Error("a turn is damaged");
    const records = (turn["records"] as unknown[]).map((record) => parseRecord(record, version));
    if (new Set(records.map((record) => record.recordId)).size !== records.length)
      throw new Error("a turn repeats a record");
    if (!records.some((record) => record.kind === "user-message"))
      throw new Error("a turn is damaged");
    return { records };
  });
  return {
    manifest: {
      format: PACK_FORMAT,
      version: PACK_VERSION,
      sourceSessionId: manifest["sourceSessionId"],
      title: manifest["title"],
      profile: manifest["profile"],
      createdAt: manifest["createdAt"],
      turns: submissions.length,
      messages: submissions.reduce((sum, turn) => sum + turn.records.length, 0),
      files: listed,
      skipped: (manifest["skipped"] as unknown[]).flatMap((item) =>
        isRecord(item) && typeof item["path"] === "string" && typeof item["reason"] === "string"
          ? [{ path: item["path"], reason: item["reason"] }]
          : [],
      ),
      sessionSha256: manifest["sessionSha256"],
    },
    submissions,
    files,
  };
}

/** Writes the pack's files under `folder`, which is new; never over anything that exists. */
export function placeFiles(folder: string, files: ReadonlyMap<string, Buffer>): void {
  for (const [path, data] of files) {
    const target = join(folder, path);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, data, { flag: "wx", mode: 0o600 });
  }
}
