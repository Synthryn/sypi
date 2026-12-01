import {
  META_KIND_NAMES,
  parseMetaAddress,
  type MetaAddress,
} from "../../../protocol/src/meta-address.ts";
import { AddressError, type AddressEntry, type AddressRun, type KindResolver } from "./types.ts";

/** Package-owned kinds; the port answers only for packages that are enabled right now. */
export interface PluginAddressPort {
  /** The namespaces (`@<name>/...`) live packages offer. */
  kinds(run: AddressRun): readonly string[];
  read(run: AddressRun, kind: string, address: MetaAddress): Promise<string>;
  /** Ids a package offers under its kind, for completion. */
  list?(run: AddressRun, kind: string): Promise<readonly AddressEntry[]>;
}

const READ_ONLY =
  "addresses are read-only for the model; the user can allow writes with the setting meta addresses: model writes";

export class AddressRuntime {
  readonly #core: ReadonlyMap<string, KindResolver>;
  readonly #plugins: () => PluginAddressPort | undefined;

  constructor(
    resolvers: readonly KindResolver[],
    plugins: () => PluginAddressPort | undefined = () => undefined,
  ) {
    this.#core = new Map(resolvers.map((resolver) => [resolver.kind, resolver]));
    this.#plugins = plugins;
  }

  /** Core kinds first, then the live package namespaces that do not shadow a core kind or each other. */
  kinds(run: AddressRun): readonly string[] {
    const names = new Set<string>(META_KIND_NAMES);
    for (const name of this.#plugins()?.kinds(run) ?? []) names.add(name);
    return [...names];
  }

  /** The text an address names. Throws `AddressError` with a message the model can act on. */
  async read(run: AddressRun, token: string): Promise<string> {
    const address = this.#parse(run, token);
    const core = this.#core.get(address.kind);
    if (core !== undefined) return core.read(run, address);
    const plugins = this.#plugins();
    if (plugins === undefined || !this.kinds(run).includes(address.kind))
      throw new AddressError(`@${address.kind}: no such kind`);
    return plugins.read(run, address.kind, address);
  }

  /** What `@kind` lists; also what completion offers after `@kind/`. */
  async list(run: AddressRun, kind: string): Promise<readonly AddressEntry[]> {
    const core = this.#core.get(kind);
    if (core !== undefined) return core.list(run);
    return this.kinds(run).includes(kind) ? ((await this.#plugins()?.list?.(run, kind)) ?? []) : [];
  }

  /**
   * A write to an address: refused unless the admitted run allows model writes, and then only for
   * the few kinds that have a write (own subagents, own artifacts, own jobs). Settings, other
   * sessions and package kinds never do.
   */
  async write(
    run: AddressRun,
    token: string,
    content: string,
    mode: "create" | "replace",
  ): Promise<string> {
    if (!run.writes) throw new AddressError(READ_ONLY);
    const address = this.#parse(run, token);
    const resolver = this.#core.get(address.kind);
    if (resolver?.write === undefined)
      throw new AddressError(`@${address.kind} cannot be written through an address`);
    return resolver.write(run, address, content, mode);
  }

  #parse(run: AddressRun, token: string): MetaAddress {
    const parsed = parseMetaAddress(token, this.kinds(run));
    if (!parsed.ok) throw new AddressError(parsed.error);
    return parsed.address;
  }
}
