import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { ExtensionsSource } from "./extensions.ts";

/** One secret setting an installed package declares, with the names that have a value (never the values). */
export interface PluginSecretRow {
  readonly origin: string;
  readonly packageId: string;
  readonly packageName: string;
  readonly secretId: string;
  readonly label: string;
  /** One value per name (a connection, an environment); an unkeyed secret has one value and no name. */
  readonly keyed: boolean;
  readonly names: readonly string[];
}
export type PluginSecretTarget = Pick<PluginSecretRow, "origin" | "packageId" | "secretId">;

export type PluginSecretListing =
  | { readonly ok: true; readonly rows: readonly PluginSecretRow[] }
  | { readonly ok: false; readonly reason: string };
export type PluginSecretOutcome =
  | { readonly ok: true; readonly names: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/** The secrets packages ask for: entered, replaced and cleared here, only ever read by the package that asked. */
export interface PluginSecretsSource {
  list(): Promise<PluginSecretListing>;
  set(target: PluginSecretTarget, name: string, value: string): Promise<PluginSecretOutcome>;
  clear(target: PluginSecretTarget, name: string): Promise<PluginSecretOutcome>;
}

const UNAVAILABLE = "this runtime does not keep package secrets";

export function unavailablePluginSecrets(): PluginSecretsSource {
  const refused = (): Promise<PluginSecretOutcome> =>
    Promise.resolve({ ok: false, reason: UNAVAILABLE });
  return {
    list: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
    set: refused,
    clear: refused,
  };
}

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : "the runtime refused the request";

function namesOf(value: unknown): readonly string[] {
  const names = (value as { names?: unknown } | null)?.names;
  if (!Array.isArray(names) || !names.every((name) => typeof name === "string"))
    throw new Error("the runtime sent an unreadable secret list");
  return names as string[];
}

/** The runtime's `client.plugin.secret.*` calls, for the packages `extensions` lists with secret settings. */
export function peerPluginSecrets(
  request: (method: string, params: ControlObject) => Promise<unknown>,
  extensions: ExtensionsSource,
): PluginSecretsSource {
  const call = async (
    method: string,
    target: PluginSecretTarget,
    name: string,
    value?: string,
  ): Promise<PluginSecretOutcome> => {
    try {
      // Only the target's identity goes on the wire: the runtime refuses a request with any other key (the row it comes from carries labels too).
      const { origin, packageId, secretId } = target;
      const params: ControlObject = {
        origin,
        packageId,
        secretId,
        name,
        ...(value === undefined ? {} : { value }),
      };
      return { ok: true, names: namesOf(await request(method, params)) };
    } catch (error) {
      return { ok: false, reason: reasonOf(error) };
    }
  };
  return {
    async list() {
      const listing = await extensions.list();
      if (!listing.ok) return listing;
      const rows: PluginSecretRow[] = [];
      for (const item of listing.installed) {
        if (item.origin === undefined) continue;
        for (const setting of item.secretSettings ?? []) {
          const target = { origin: item.origin, packageId: item.id, secretId: setting.id };
          const stored = await call("client.plugin.secret.status", target, "");
          if (!stored.ok) return stored;
          rows.push({
            ...target,
            packageName: item.displayName ?? item.name,
            label: setting.label,
            keyed: setting.keyed,
            names: stored.names,
          });
        }
      }
      return { ok: true, rows };
    },
    set: (target, name, value) => call("client.plugin.secret.set", target, name, value),
    clear: (target, name) => call("client.plugin.secret.clear", target, name),
  };
}

const keyOf = (t: PluginSecretTarget) => JSON.stringify([t.origin, t.packageId, t.secretId]);

/** Secrets held in this process, for the scripted fixture and tests; values are kept only to refuse blanks. */
export function inMemoryPluginSecrets(declared: readonly PluginSecretRow[]): PluginSecretsSource {
  const stored = new Map<string, Set<string>>(
    declared.map((row) => [
      JSON.stringify([row.origin, row.packageId, row.secretId]),
      new Set(row.names),
    ]),
  );
  const names = (t: PluginSecretTarget): PluginSecretOutcome => ({
    ok: true,
    names: [...(stored.get(keyOf(t)) ?? [])].toSorted((a, b) => a.localeCompare(b)),
  });
  return {
    list: () =>
      Promise.resolve({
        ok: true,
        rows: declared.map((row) => ({
          ...row,
          names: (names(row) as { names: readonly string[] }).names,
        })),
      }),
    set(target, name, value) {
      if (value.length < 4) return Promise.resolve({ ok: false, reason: "invalid plugin secret" });
      stored.get(keyOf(target))?.add(name);
      return Promise.resolve(names(target));
    },
    clear(target, name) {
      stored.get(keyOf(target))?.delete(name);
      return Promise.resolve(names(target));
    },
  };
}
