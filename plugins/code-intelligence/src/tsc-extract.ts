import { createReadStream, mkdirSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";

const BLOCK = 512;
const PREFIX = "package/lib/";
/** The compiler is ~26 MB; these caps stop a hostile or corrupt archive long before memory or disk matter. */
export const EXTRACT_LIMITS = {
  entryBytes: 64 * 1024 * 1024,
  totalBytes: 160 * 1024 * 1024,
  entries: 2000,
};

type State =
  | { kind: "header"; pending: Buffer }
  | { kind: "body"; left: number; pad: number; file: FileHandle | undefined }
  | { kind: "end" };

const fresh = (): State => ({ kind: "header", pending: Buffer.alloc(0) });

const finish = async (body: Extract<State, { kind: "body" }>) => {
  await body.file?.close();
};

const text = (block: Buffer, from: number, length: number): string => {
  const raw = block.subarray(from, from + length);
  const end = raw.indexOf(0);
  return raw.toString("utf8", 0, end < 0 ? raw.length : end);
};

function octal(block: Buffer, from: number, length: number, what: string): number {
  // A leading high bit is the base-256 form for numbers too large for octal: no entry here is that big.
  if ((block[from] ?? 0) & 0x80) throw new Error(`The archive has an oversized ${what}.`);
  const value = text(block, from, length).trim();
  if (!/^[0-7]*$/u.test(value)) throw new Error(`The archive has a damaged ${what}.`);
  return value === "" ? 0 : Number.parseInt(value, 8);
}

/** Every entry name, wanted or not, must stay inside the archive's own root. */
function checkName(name: string): string[] {
  if (name === "" || name.startsWith("/") || name.includes("\\") || name.includes("\0"))
    throw new Error(`The archive has an unsafe path: ${JSON.stringify(name)}.`);
  const segments = name.split("/");
  if (segments.at(-1) === "") segments.pop();
  if (segments.some((part) => part === ".." || part === "." || part === ""))
    throw new Error(`The archive has an unsafe path: ${JSON.stringify(name)}.`);
  return segments;
}

/**
 * Unpacks `package/lib/**` of an npm tarball into `target` (created, must not hold the entries yet).
 * Only regular files and directories are accepted; a link, device, absolute path, `..` segment,
 * duplicate file or entry over the size caps fails the whole extraction. The caller removes `target`
 * on failure. Reads the archive as a stream, so memory stays flat.
 */
export async function extractTscLib(archive: string, target: string): Promise<void> {
  let state: State = fresh();
  let seen = 0;
  let entries = 0;
  let files = 0;
  mkdirSync(target, { recursive: true });

  const begin = async (block: Buffer): Promise<State> => {
    if (block.every((byte) => byte === 0)) return { kind: "end" };
    const sum = [...block].reduce(
      (total, byte, index) => total + (index >= 148 && index < 156 ? 32 : byte),
      0,
    );
    if (sum !== octal(block, 148, 8, "header")) throw new Error("The archive is damaged.");
    if (++entries > EXTRACT_LIMITS.entries) throw new Error("The archive has too many entries.");
    const prefix = text(block, 345, 155);
    const name = `${prefix === "" ? "" : `${prefix}/`}${text(block, 0, 100)}`;
    const segments = checkName(name);
    const size = octal(block, 124, 12, "size");
    if (size > EXTRACT_LIMITS.entryBytes) throw new Error("The archive has an oversized entry.");
    const pad = (BLOCK - (size % BLOCK)) % BLOCK;
    const type = String.fromCharCode(block[156] ?? 0);
    // Extended headers only describe the next entry; the name checked above is the one used.
    if (type === "x" || type === "g" || type === "5")
      return { kind: "body", left: size, pad, file: undefined };
    if (type !== "0" && type !== "\0")
      throw new Error(`The archive has an unsupported entry: ${JSON.stringify(name)}.`);
    if (!name.startsWith(PREFIX)) return { kind: "body", left: size, pad, file: undefined };
    const relative = segments.slice(2);
    const path = join(target, ...relative);
    mkdirSync(dirname(path), { recursive: true });
    const mode = relative.join("/") === "tsc" ? 0o755 : 0o644;
    const file = await open(path, "wx", mode).catch(() => {
      throw new Error(`The archive has the same file twice: ${JSON.stringify(name)}.`);
    });
    await file.chmod(mode);
    files++;
    return { kind: "body", left: size, pad, file };
  };

  let failure: unknown;
  try {
    await pipeline(createReadStream(archive), createGunzip(), async (source) => {
      try {
        for await (const chunk of source as AsyncIterable<Buffer>) {
          seen += chunk.length;
          if (seen > EXTRACT_LIMITS.totalBytes)
            throw new Error("The archive unpacks to too much data.");
          let pos = 0;
          while (pos < chunk.length && state.kind !== "end") {
            if (state.kind === "header") {
              const take = chunk.subarray(pos, pos + BLOCK - state.pending.length);
              pos += take.length;
              const block = Buffer.concat([state.pending, take]);
              if (block.length < BLOCK) {
                state = { kind: "header", pending: block };
                continue;
              }
              state = await begin(block);
              if (state.kind === "body" && state.left === 0 && state.pad === 0) {
                await finish(state);
                state = fresh();
              }
              continue;
            }
            const data = Math.min(state.left, chunk.length - pos);
            if (data > 0) await state.file?.write(chunk, pos, data);
            state.left -= data;
            pos += data;
            if (state.left > 0) continue;
            const pad = Math.min(state.pad, chunk.length - pos);
            state.pad -= pad;
            pos += pad;
            if (state.pad === 0) {
              await finish(state);
              state = fresh();
            }
          }
        }
      } catch (cause) {
        failure = cause;
        throw cause;
      }
    });
  } catch (cause) {
    // A throw inside the reader reaches pipeline as a generic "aborted"; the cause is the useful part.
    throw failure ?? cause;
  } finally {
    if (state.kind === "body") await state.file?.close().catch(() => undefined);
  }
  if (state.kind === "body" || (state.kind === "header" && state.pending.length > 0))
    throw new Error("The archive ends early.");
  if (!files) throw new Error("The archive has no compiler in it.");
}
