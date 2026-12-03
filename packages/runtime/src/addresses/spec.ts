import type {
  AddressBacking,
  AddressSelector,
  AddressTier,
  AddressWriteScope,
  MetaAddress,
} from "../../../protocol/src/meta-address.ts";
import type { AddressAvailability, AddressEntry, AddressRun } from "./types.ts";

export interface AddressWritePolicy {
  /**
   * `handler`: the kind's own `handler` does the write. `located-file`: the address names a real
   * file (`locate`) and the file tools (workspace scope) or the router (sandbox scope) write it.
   */
  readonly performer: "handler" | "located-file";
  readonly scope: AddressWriteScope;
  readonly tier: Exclude<AddressTier, "read">;
  /** The tier of one address when it differs from `tier` (a stop is `exec` where a message is `write`). */
  tierOf?(address: MetaAddress): Exclude<AddressTier, "read">;
  /** The most bytes one write may carry. */
  readonly maxBytes: number;
  handler?(
    run: AddressRun,
    address: MetaAddress,
    content: string,
    mode: "create" | "replace",
  ): Promise<string>;
  /** After a command wrote the located file: why the file must go (the store's total limit), else undefined. */
  overflow?(run: AddressRun, address: MetaAddress): string | undefined;
  /** The folder every file this kind's commands may write lives in; a removal after a command stays inside it. */
  root?(run: AddressRun): string;
  /** Throws an `AddressError` naming the rule when the address cannot be the target of this write. */
  validate?(
    run: AddressRun,
    address: MetaAddress,
    mode: "create" | "replace",
    bytes?: number,
  ): void;
}

/** Everything the router needs to know about one kind. Core and package kinds register the same way. */
export interface AddressKindSpec {
  readonly kind: string;
  /** One short line for the model's instructions and `@help`. */
  readonly summary: string;
  readonly backing: AddressBacking;
  readonly selector: AddressSelector;
  /** False hides the kind from this run's instructions and listings; absent means always available. */
  available?(run: AddressAvailability): boolean;
  /** The entries of `list` are readable addresses, so searching the bare kind searches each of them (a package kind that declares a list). */
  readonly searchable?: boolean;
  /** The entries under the kind: what a bare `@kind` shows and completion offers after `@kind/`. */
  list(run: AddressRun): Promise<readonly AddressEntry[]>;
  /** Entries whose path starts with `prefix`; defaults to filtering `list`. */
  complete?(run: AddressRun, prefix: string): Promise<readonly AddressEntry[]>;
  read(run: AddressRun, address: MetaAddress): Promise<string>;
  /** Present only for kinds the model may write to its own things. */
  readonly write?: AddressWritePolicy;
  /** The real local file an address names, or undefined when this address has none. */
  locate?(run: AddressRun, address: MetaAddress): string | undefined;
}

const KIND_NAME = /^[a-z][a-z0-9-]{0,31}$/u;
/** The longest one-line summary a kind may carry. */
export const MAX_SUMMARY_LENGTH = 100;
const MAX_WRITE_BYTES = 16 * 1024 * 1024;

/** Refuses a spec whose parts contradict each other, so a bad kind fails at registration, not at a model's call. */
export function validateKindSpec(spec: AddressKindSpec): void {
  const fail = (why: string): never => {
    throw new TypeError(`address kind "${spec.kind}": ${why}`);
  };
  if (!KIND_NAME.test(spec.kind)) fail("the name is lowercase letters, digits and - up to 32");
  if (
    spec.summary === "" ||
    spec.summary.length > MAX_SUMMARY_LENGTH ||
    /[\r\n]/u.test(spec.summary)
  )
    fail("the summary is one line of at most 100 characters");
  if (spec.backing === "file" && spec.locate === undefined) fail("a file-backed kind must locate");
  if (spec.backing !== "file" && spec.locate !== undefined)
    fail("only a file-backed kind locates a file");
  const policy = spec.write;
  if (policy === undefined) return;
  if (spec.backing === "remote") fail("a remote kind cannot be written");
  if (
    !Number.isInteger(policy.maxBytes) ||
    policy.maxBytes < 1 ||
    policy.maxBytes > MAX_WRITE_BYTES
  )
    fail(`a write carries 1 to ${MAX_WRITE_BYTES} bytes`);
  if (policy.performer === "handler" && policy.handler === undefined)
    fail("a handler write needs its handler");
  if (policy.performer === "located-file") {
    if (policy.handler !== undefined) fail("a located-file write has no handler");
    if (spec.backing !== "file") fail("a located-file write needs a file-backed kind");
  }
  if (policy.scope === "workspace" && policy.performer !== "located-file")
    fail("a workspace write goes through the file tools on a located file");
  if (policy.scope === "sandbox" && spec.backing === "live")
    fail("a sandbox write targets artifacts, not live state");
  if ((policy.scope === "coordination" || policy.scope === "reply") && spec.backing !== "live")
    fail(`a ${policy.scope} write controls live state`);
  if (policy.scope !== "workspace" && policy.tier === "exec" && policy.performer !== "handler")
    fail("an exec-tier write is performed by the kind's own handler");
}
