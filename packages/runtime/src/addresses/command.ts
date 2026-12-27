import { lstatSync, unlinkSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { formatMetaAddress, type AddressTier } from "../../../protocol/src/meta-address.ts";
import type { CommandToolCall } from "../agent/file-tool-prepare.ts";
import { ADDRESS_READ_ONLY, type AddressRuntime } from "./runtime.ts";
import { AddressError, type AddressRun } from "./types.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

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
 * Lets a command refer to addresses. A file-backed address becomes its real local file (stable argv), tier `read`;
 * the command could still change it, which the approval note says, and a kind with a write policy keeps its size limit.
 * `> @out/name` (or any other output redirection) makes the file an artifact the command writes, which needs the run's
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
  /** Labels a command receives as real files it could change although it only reads them. */
  const changeable = new Set<string>();
  const written: {
    readonly path: string;
    readonly label: string;
    readonly maxBytes: number;
    /** True for a redirect target; a file the command merely received is never removed for the session total. */
    readonly redirect: boolean;
    readonly root: string | undefined;
    readonly overflow: () => string | undefined;
  }[] = [];
  let tier: AddressTier = "read";
  const expand = (token: string, redirect: boolean): string | undefined => {
    const kind = token.slice(1).split("/")[0] ?? "";
    if (!known.has(kind)) return undefined;
    const { address, spec } = runtime.resolve(run, token);
    const path = spec.locate?.(run, address);
    if (path === undefined) return undefined;
    const label = formatMetaAddress({ kind, path: address.path, query: {} });
    let use: AddressTier = "read";
    if (redirect) {
      if (spec.write === undefined) throw new AddressError(`${label} cannot be written`);
      if (!run.writes) throw new AddressError(ADDRESS_READ_ONLY);
      spec.write.validate?.(run, address, "replace");
      use = spec.write.tier;
      written.push({
        path,
        label,
        maxBytes: spec.write.maxBytes,
        redirect: true,
        root: spec.write.root?.(run),
        overflow: () => spec.write?.overflow?.(run, address),
      });
    } else if (runtime.readLocated(run, token) === undefined) {
      throw new AddressError(`${label} is not a file to read; read it with the read tool`);
    } else if (spec.write !== undefined) {
      // A bare token still hands over the real file: `cp a @out/x`, `tee`, `sed -i` can change it.
      written.push({
        path,
        label,
        maxBytes: spec.write.maxBytes,
        redirect: false,
        root: spec.write.root?.(run),
        overflow: () => spec.write?.overflow?.(run, address),
      });
      changeable.add(label);
    }
    const before = seen.get(label);
    if (before === undefined || rank[use] > rank[before]) seen.set(label, use);
    if (rank[use] > rank[tier]) tier = use;
    return path;
  };
  const rewrite = (text: string): string =>
    text.replace(TOKEN, (match, redirect: string | undefined, token: string) => {
      const path = expand(token, redirect !== undefined);
      return path === undefined ? match : `${redirect ?? ""}${path}`;
    });
  const argv = call.argv.map((word, index) =>
    // `echo hi > @out/x` as separate words: the word after `>` is a redirect target.
    REDIRECT_WORD.test(call.argv[index - 1] ?? "") && /^@[a-z]/u.test(word)
      ? (expand(word, true) ?? word)
      : rewrite(word),
  );
  if (seen.size === 0) return undefined;
  const note = ` [addresses: ${[...seen].map(([label, use]) => `${label} (${use}${changeable.has(label) && use === "read" ? "; the command receives the real file" : ""})`).join(", ")}]`;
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
          const oversized = lstatSync(target.path).size > target.maxBytes;
          const reason = oversized ? undefined : target.redirect ? target.overflow() : undefined;
          if (!oversized && reason === undefined) continue;
          if (!removable(target.path, target.root)) {
            notes.push(`${target.label} was left in place: its location is no longer verified`);
            continue;
          }
          unlinkSync(target.path);
          notes.push(
            oversized
              ? `${target.label} is limited to ${target.maxBytes} bytes; it was removed`
              : `${target.label} was removed: ${reason}`,
          );
        } catch {
          // The command did not create it.
        }
      }
      return notes.length === 0 ? undefined : notes.join("\n");
    },
  };
}

/** A plain file whose parent is the kind's folder or below it with no link on the way (a command may have swapped one in). */
function removable(path: string, root: string | undefined): boolean {
  if (!lstatSync(path).isFile()) return false;
  if (root === undefined) return true;
  const parent = dirname(path);
  if (parent !== root && !parent.startsWith(`${root}${sep}`)) return false;
  return realPath(parent) === join(realPath(root), relative(root, parent));
}
