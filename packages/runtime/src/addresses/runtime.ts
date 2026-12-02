import { createHash } from "node:crypto";
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  formatMetaAddress,
  META_KIND_NAMES,
  parseMetaAddress,
  selectorError,
  type AddressTier,
  type MetaAddress,
} from "../../../protocol/src/meta-address.ts";
import { validateKindSpec, type AddressKindSpec } from "./spec.ts";
import {
  AddressError,
  type AddressAvailability,
  type AddressEntry,
  type AddressRun,
} from "./types.ts";

/** Package-owned kinds; the port answers only for packages that are enabled right now. */
export interface PluginAddressPort {
  /** The namespaces (`@<name>/...`) live packages offer. */
  kinds(run: AddressAvailability): readonly string[];
  read(run: AddressRun, kind: string, address: MetaAddress): Promise<string>;
  /** Whether the package also declares a write for its kind; without it the kind stays read-only. */
  writable?(run: AddressAvailability, kind: string): boolean;
  /** Replaces what the address names with `content`; the package may refuse. Returns the receipt. */
  write?(run: AddressRun, kind: string, address: MetaAddress, content: string): Promise<string>;
  /** Whether the package declares a `list`, so its entries are real readable addresses a container search may read. */
  lists?(run: AddressAvailability, kind: string): boolean;
  /** What a package offers under its kind, for completion and container search; `[]` without a declared list. */
  list?(run: AddressRun, kind: string): Promise<readonly AddressEntry[]>;
  /** The one line a package gives for its kind in the model's instructions. */
  summary?(run: AddressAvailability, kind: string): string | undefined;
}

const SETTINGS_OFF =
  "settings changes are off; the user can allow them with the setting settings changes";
export const ADDRESS_READ_ONLY =
  "addresses are read-only for the model; the user can allow writes with the setting meta addresses: model writes";
const PACKAGE_SUMMARY = "a package's own kind";
/** The most text a reader may take from an address to make an edit against. */
const MAX_EDIT_BYTES = 16 * 1024 * 1024;
/** The most entries one container or glob search reads. */
const MAX_SEARCH_ENTRIES = 200;

const revisionOf = (text: string): string =>
  `sha256:${createHash("sha256").update(text).digest("hex")}`;

/** The most one package write may carry. */
const PACKAGE_WRITE_BYTES = 1024 * 1024;

/** A package's kind as the router sees it: text behind the package's own tool, `:from-to` lines; writable only if the package declares a write. */
function packageSpec(
  port: PluginAddressPort,
  run: AddressAvailability,
  kind: string,
): AddressKindSpec {
  const writePort = port.write?.bind(port);
  return {
    kind,
    summary: port.summary?.(run, kind) ?? PACKAGE_SUMMARY,
    backing: "remote",
    // A package decides its own `?query` selectors; only `:from-to` is the router's (read applies it).
    selector: "opaque",
    list: async (listRun) => (await port.list?.(listRun, kind)) ?? [],
    ...(port.lists?.(run, kind) === true ? { searchable: true } : {}),
    read: (readRun, address) => port.read(readRun, kind, address),
    ...(writePort !== undefined && port.writable?.(run, kind) === true
      ? {
          write: {
            performer: "handler" as const,
            scope: "workspace" as const,
            tier: "write" as const,
            maxBytes: PACKAGE_WRITE_BYTES,
            handler: (writeRun: AddressRun, address: MetaAddress, content: string) =>
              writePort(writeRun, kind, address, content),
          },
        }
      : {}),
  };
}

/** What the tools need to know about one address before they act on it. */
export interface ResolvedAddress {
  readonly address: MetaAddress;
  readonly spec: AddressKindSpec;
}

/**
 * The one place an address is understood. Each kind registers an `AddressKindSpec` (backing,
 * selector grammar, list/complete hooks, optional write policy and `locate`); every model tool
 * (read, write, edit, search, shell) asks the router instead of knowing any kind by name.
 */
export class AddressRuntime {
  readonly #kinds = new Map<string, AddressKindSpec>();
  readonly #plugins: () => PluginAddressPort | undefined;

  constructor(
    specs: readonly AddressKindSpec[] = [],
    plugins: () => PluginAddressPort | undefined = () => undefined,
  ) {
    this.#plugins = plugins;
    for (const spec of specs) this.register(spec);
  }

  /**
   * Adds a core kind. Its name must be one the protocol reserves (a reserved name always wins over
   * a package's) and unused; the spec must be consistent (`validateKindSpec`).
   */
  register(spec: AddressKindSpec): this {
    validateKindSpec(spec);
    if (!META_KIND_NAMES.includes(spec.kind))
      throw new TypeError(`address kind "${spec.kind}" is not a reserved kind name`);
    if (this.#kinds.has(spec.kind))
      throw new TypeError(`address kind "${spec.kind}" is already registered`);
    this.#kinds.set(spec.kind, Object.freeze(spec));
    return this;
  }

  /** Core kinds first, then the live package namespaces that do not shadow a core kind or each other. */
  kinds(run: AddressAvailability): readonly string[] {
    const names = new Set<string>(META_KIND_NAMES);
    for (const name of this.#plugins()?.kinds(run) ?? []) names.add(name);
    return [...names];
  }

  /** The kinds this run can use, in registration order: what its instructions and `@help` show. */
  describe(
    run: AddressAvailability,
  ): readonly { readonly kind: string; readonly summary: string; readonly writable: boolean }[] {
    const rows = [...this.#kinds.values()]
      .filter((spec) => spec.available?.(run) !== false)
      .map((spec) => ({
        kind: spec.kind,
        summary: spec.summary,
        writable:
          spec.write !== undefined &&
          run.writeTool !== false &&
          this.#mayWrite(run, spec.write.scope),
      }));
    const port = this.#plugins();
    if (port !== undefined)
      for (const name of port.kinds(run))
        if (!rows.some((row) => row.kind === name) && !this.#kinds.has(name))
          rows.push({
            kind: name,
            summary: packageSpec(port, run, name).summary,
            writable:
              port.writable?.(run, name) === true &&
              run.writeTool !== false &&
              this.#mayWrite(run, "workspace"),
          });
    return rows;
  }

  /** The text for the model's instructions: one short line per enabled kind and a pointer to `@help`. */
  instructions(run: AddressAvailability): string {
    const rows = this.describe(run).filter((row) => row.kind !== "help");
    return [
      "Meta addresses name things SyPi keeps. Use @kind/path as the path of read, search, edit or write, or inside a command. Kinds:",
      ...rows.map((row) => `@${row.kind}  ${row.summary}${row.writable ? " (writable)" : ""}`),
      "Read @help for the grammar.",
    ].join("\n");
  }

  /** The spec behind a kind for this run: a core kind, or a live package's. */
  spec(run: AddressRun, kind: string): AddressKindSpec | undefined {
    const core = this.#kinds.get(kind);
    if (core !== undefined) return core;
    const port = this.#plugins();
    return port !== undefined && this.kinds(run).includes(kind)
      ? packageSpec(port, run, kind)
      : undefined;
  }

  /** Parses a token and finds its spec; throws `AddressError` with a message the model can act on. */
  resolve(run: AddressRun, token: string): ResolvedAddress {
    const parsed = parseMetaAddress(token, this.kinds(run));
    if (!parsed.ok) throw new AddressError(parsed.error);
    const spec = this.spec(run, parsed.address.kind);
    if (spec === undefined) throw new AddressError(`@${parsed.address.kind}: no such kind`);
    const bad = selectorError(parsed.address, spec.selector);
    if (bad !== undefined) throw new AddressError(bad);
    return { address: parsed.address, spec };
  }

  /** The text an address names. */
  async read(run: AddressRun, token: string): Promise<string> {
    const { address, spec } = this.resolve(run, token);
    return spec.read(run, address);
  }

  /** What `@kind` lists; also what completion offers after `@kind/`. */
  async list(run: AddressRun, kind: string): Promise<readonly AddressEntry[]> {
    return (await this.spec(run, kind)?.list(run)) ?? [];
  }

  /** The entries of `kind` whose path starts with `prefix`. */
  async complete(run: AddressRun, kind: string, prefix: string): Promise<readonly AddressEntry[]> {
    const spec = this.spec(run, kind);
    if (spec === undefined) return [];
    if (spec.complete !== undefined) return spec.complete(run, prefix);
    return (await spec.list(run)).filter((entry) => entry.path.startsWith(prefix));
  }

  /** The real local file an address names (where it is, or would be created), if its kind locates one. */
  locate(run: AddressRun, token: string): string | undefined {
    const { address, spec } = this.resolve(run, token);
    return spec.locate?.(run, address);
  }

  /** The tier a use of this address is judged at: `write` kinds count as their policy's tier. */
  tier(run: AddressRun, token: string, use: "read" | "write"): AddressTier {
    const { address, spec } = this.resolve(run, token);
    return use === "write" ? (spec.write?.tierOf?.(address) ?? spec.write?.tier ?? "read") : "read";
  }

  /**
   * Entries to search under a glob address (`@out/*.md`, `@skills/review/*.md`) or a container of
   * a file-backed kind (`@out`, `@skills`), each with the text to search; at most `MAX_SEARCH_ENTRIES`.
   * Any other container is undefined: its listing text is what gets searched, not every entry.
   */
  async entries(
    run: AddressRun,
    token: string,
  ): Promise<
    | {
        readonly entries: readonly { readonly address: string; readonly text: string }[];
        readonly more: boolean;
      }
    | undefined
  > {
    const { address, spec } = this.resolve(run, token);
    const glob = address.path.some((part) => part.includes("*"));
    if (address.path.length > 0 ? !glob : spec.backing !== "file" && spec.searchable !== true)
      return undefined;
    // A glob is matched against the whole path below the kind, so `review/*.md` stays in `review/`.
    const pattern = glob
      ? new RegExp(
          `^${address.path
            .join("/")
            .replace(/[.+?^${}()|[\]\\]/gu, "\\$&")
            .replace(/\*\*\/|\*\*|\*/gu, (star) =>
              star === "**/" ? "(?:.*/)?" : star === "**" ? ".*" : "[^/]*",
            )}$`,
          "u",
        )
      : undefined;
    const out: { address: string; text: string }[] = [];
    let more = false;
    let tried = 0;
    for (const entry of await spec.list(run)) {
      if (pattern !== undefined && !pattern.test(entry.path)) continue;
      if (tried >= MAX_SEARCH_ENTRIES) {
        more = true;
        break;
      }
      tried += 1;
      const path = entry.path.split("/");
      const name = formatMetaAddress({ kind: spec.kind, path, query: {} });
      try {
        out.push({ address: name, text: await spec.read(run, { ...address, path }) });
      } catch {
        // An entry that cannot be read is simply not searched.
      }
    }
    return { entries: out, more };
  }

  /**
   * A write to an address: refused unless the admitted run allows model writes, and then only for
   * kinds whose spec has a write policy. A `workspace`-scope located file is the file tools' to
   * write (`writeAddress` hands it over); everything else is done here.
   */
  async write(
    run: AddressRun,
    token: string,
    content: string,
    mode: "create" | "replace",
  ): Promise<string> {
    const { address, spec } = this.resolve(run, token);
    const policy = spec.write;
    if (!this.#mayWrite(run, policy?.scope))
      throw new AddressError(policy?.scope === "settings" ? SETTINGS_OFF : ADDRESS_READ_ONLY);
    if (policy === undefined)
      throw new AddressError(`@${address.kind} cannot be written through an address`);
    if (Buffer.byteLength(content) > policy.maxBytes)
      throw new AddressError(`a write to @${address.kind} is at most ${policy.maxBytes} bytes`);
    if (policy.performer === "handler") {
      if (policy.handler === undefined) throw new AddressError(`@${address.kind} has no writer`);
      policy.validate?.(run, address, mode, Buffer.byteLength(content));
      return policy.handler(run, address, content, mode);
    }
    if (policy.scope === "workspace")
      throw new AddressError(
        `@${address.kind} names a workspace file; use the file tools on its path`,
      );
    policy.validate?.(run, address, mode, Buffer.byteLength(content));
    const path = spec.locate?.(run, address);
    if (path === undefined) throw new AddressError(`${formatMetaAddress(address)} names no file`);
    writeSandboxFile(path, content, mode, formatMetaAddress(address));
    return `wrote ${Buffer.byteLength(content)} bytes to ${formatMetaAddress({ ...address, query: {} })}`;
  }

  /** The whole text of an address that names an existing local file, whatever the run's write setting. */
  readLocated(run: AddressRun, token: string): string | undefined {
    const { address, spec } = this.resolve(run, token);
    const path = spec.locate?.(run, address);
    return path === undefined ? undefined : readRegular(path);
  }

  /**
   * The workspace file a `workspace`-scope write policy locates: the file tools write and edit it
   * under their own grants and approvals instead of the router.
   */
  workspaceFile(run: AddressRun, token: string): string | undefined {
    const { address, spec } = this.resolve(run, token);
    return spec.write?.scope === "workspace" ? spec.locate?.(run, address) : undefined;
  }

  /**
   * The whole text and revision of an address the model may edit (an existing located file of a
   * writable kind outside the workspace, with writes allowed), or undefined when it is not editable.
   */
  async editable(
    run: AddressRun,
    token: string,
  ): Promise<{ readonly text: string; readonly revision: string } | undefined> {
    if (!run.writes) return undefined;
    const { spec } = this.resolve(run, token);
    if (spec.write?.performer !== "located-file" || spec.write.scope === "workspace")
      return undefined;
    const text = this.readLocated(run, token);
    return text === undefined ? undefined : { text, revision: revisionOf(text) };
  }

  /** A reply is never gated and a settings change has its own switch (the person's card decides it); the rest follow model writes. */
  #mayWrite(run: AddressAvailability, scope: string | undefined): boolean {
    if (scope === "settings") return run.settingsWrites === true;
    return run.writes || scope === "reply";
  }

  /** A reply to the person is not a mutation, so it is the one write the model-writes setting does not gate. */
  isReply(run: AddressRun, token: string): boolean {
    try {
      return this.resolve(run, token).spec.write?.scope === "reply";
    } catch {
      return false;
    }
  }
}

function readRegular(path: string): string | undefined {
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > MAX_EDIT_BYTES) return undefined;
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Writes through a temporary sibling so a reader never sees half a file; refuses anything that is not a plain file. */
function writeSandboxFile(
  path: string,
  content: string,
  mode: "create" | "replace",
  label: string,
): void {
  let exists = false;
  try {
    exists = lstatSync(path).isFile();
    if (!exists) throw new AddressError(`${label} is not a plain file`);
  } catch (error) {
    if (error instanceof AddressError) throw error;
  }
  if (exists && mode === "create") throw new AddressError(`${label} exists; use replace`);
  const temporary = join(dirname(path), `.write-${process.pid}-${Date.now()}`);
  try {
    writeFileSync(temporary, content, { mode: 0o600, flag: "wx" });
    renameSync(temporary, path);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      // Nothing was left behind.
    }
    throw error;
  }
}
