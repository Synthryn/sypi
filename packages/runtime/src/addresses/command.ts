import { copyFileSync, lstatSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { formatMetaAddress, type AddressTier } from "../../../protocol/src/meta-address.ts";
import type { CommandToolCall } from "../agent/file-tool-prepare.ts";
import { ADDRESS_READ_ONLY, type AddressRuntime } from "./runtime.ts";
import { AddressError, type AddressRun } from "./types.ts";

/** Output redirections: `>`, `>>`, `2>`, `&>`, `>|`, `>&` and `<>`, which also opens its file for writing. */
const OUTPUT_REDIRECT = String.raw`(?:\d*|&)(?:>>?\|?|>&|<>)`;
/**
 * `@kind/path` words inside a command: not preceded by a word character or path/scope punctuation,
 * so `user@host`, `./@types/x` and `npm i @types/node` (no such kind) are left alone.
 */
const TOKEN = new RegExp(
  String.raw`(${OUTPUT_REDIRECT}\s*["']?)?(?<![\w@./~$-])(@[a-z][a-z0-9-]*(?:/[^\s"'\x60|;&<>()$\\*?[\]{}]*)?)`,
  "gu",
);
const REDIRECT_WORD = new RegExp(`${OUTPUT_REDIRECT}$`, "u");
const WHY_BYTES = 4096;

export interface PreparedCommand {
  /** The call with every file-backed address replaced by its real file and the addresses named in `why`. */
  readonly call: CommandToolCall;
  /** The highest tier of the addresses the command involves. */
  readonly tier: AddressTier;
  /** Run once the command finished: removes redirected files that outgrew their kind's limit, returns a note. */
  finish(): string | undefined;
}

const rank: Record<AddressTier, number> = { read: 0, write: 1, exec: 2 };

/**
 * Lets a command refer to addresses. A file-backed address becomes a read-only temporary copy of its file;
 * `> @out/name` (or any other output redirection) names the real file, an artifact an artifact the command writes, which needs the run's
 * model-writes setting and the kind's write policy; any other kind is left as the text it is.
 * The command then goes through the shell's normal review and approval.
 * Throws `AddressError` when a reference cannot be honoured.
 */
export function prepareCommandAddresses(
  deps: { readonly runtime: AddressRuntime; readonly run: AddressRun },
  call: CommandToolCall,
): PreparedCommand | undefined {
  const { runtime, run } = deps;
  const known = new Set(runtime.kinds(run));
  const seen = new Map<string, AddressTier>();
  /** Per-command copies handed to bare tokens; whatever a command writes to one is discarded. */
  const copies: {
    readonly dir: string;
    readonly path: string;
    readonly source: string;
    readonly label: string;
  }[] = [];
  const written: { readonly path: string; readonly label: string; readonly maxBytes: number }[] =
    [];
  let tier: AddressTier = "read";
  const expand = (token: string, redirect: boolean): string | undefined => {
    const kind = token.slice(1).split("/")[0] ?? "";
    if (!known.has(kind)) return undefined;
    const { address, spec } = runtime.resolve(run, token);
    let path = spec.locate?.(run, address);
    if (path === undefined) return undefined;
    const label = formatMetaAddress({ kind, path: address.path, query: {} });
    let use: AddressTier = "read";
    if (redirect) {
      if (spec.write === undefined) throw new AddressError(`${label} cannot be written`);
      if (!run.writes) throw new AddressError(ADDRESS_READ_ONLY);
      spec.write.validate?.(run, address, "replace");
      use = spec.write.tier;
      written.push({ path, label, maxBytes: spec.write.maxBytes });
    } else if (runtime.readLocated(run, token) === undefined) {
      throw new AddressError(`${label} is not a file to read; read it with the read tool`);
    } else if (spec.write !== undefined) {
      // A bare token is read-only context: the command gets a throwaway copy, never the artifact itself.
      const dir = mkdtempSync(join(tmpdir(), "sypi-addr-"));
      const copy = join(dir, basename(path));
      copies.push({ dir, path: copy, source: path, label });
      copyFileSync(path, copy);
      path = copy;
    }
    const before = seen.get(label);
    if (before === undefined || rank[use] > rank[before]) seen.set(label, use);
    if (rank[use] > rank[tier]) tier = use;
    return path;
  };
  const cleanup = () => {
    for (const copy of copies) rmSync(copy.dir, { recursive: true, force: true });
  };
  const rewrite = (text: string): string =>
    text.replace(TOKEN, (match, redirect: string | undefined, token: string) => {
      const path = expand(token, redirect !== undefined);
      return path === undefined ? match : `${redirect ?? ""}${path}`;
    });
  let argv: string[];
  try {
    argv = call.argv.map((word, index) =>
      // `echo hi > @out/x` as separate words: the word after `>` is a redirect target.
      REDIRECT_WORD.test(call.argv[index - 1] ?? "") && /^@[a-z]/u.test(word)
        ? (expand(word, true) ?? word)
        : rewrite(word),
    );
  } catch (error) {
    cleanup();
    throw error;
  }
  if (seen.size === 0) return undefined;
  const note = ` [addresses: ${[...seen].map(([label, use]) => `${label} (${use})`).join(", ")}]`;
  const room = Math.max(0, WHY_BYTES - Buffer.byteLength(note));
  const why = `${Buffer.from(call.why)
    .subarray(0, room)
    .toString("utf8")
    .replace(/\uFFFD$/u, "")}${note}`;
  return {
    call: Object.freeze({ ...call, argv: Object.freeze(argv), why }),
    tier,
    finish() {
      const notes: string[] = [];
      for (const target of written) {
        try {
          if (lstatSync(target.path).size > target.maxBytes) {
            unlinkSync(target.path);
            notes.push(`${target.label} is limited to ${target.maxBytes} bytes; it was removed`);
          }
        } catch {
          // The command did not create it.
        }
      }
      for (const copy of copies) {
        try {
          if (!readFileSync(copy.path).equals(readFileSync(copy.source)))
            notes.push(
              `${copy.label} was given to the command as a read-only copy; its changes were discarded (write with > ${copy.label} to change it)`,
            );
        } catch {
          notes.push(`${copy.label}: the command's changes to its read-only copy were discarded`);
        }
      }
      cleanup();
      return notes.length === 0 ? undefined : notes.join("\n");
    },
  };
}
