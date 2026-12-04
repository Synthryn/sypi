import { createHash } from "node:crypto";
import { join } from "node:path";
import { CredentialStore, type CredentialBinding } from "../../providers/_shared/credentials.ts";

/** A secret is 4 to 1024 printable ASCII characters: it can travel in an environment variable, and is long enough to mask in output. */
export const PLUGIN_SECRET_VALUE = /^[\x20-\x7e]{4,1024}$/u;
/** The name picking one value of a keyed secret: a connection, an environment. */
export const PLUGIN_SECRET_NAME = /^[A-Za-z0-9._ -]{0,128}$/u;

interface PluginSecretKey {
  readonly origin: string;
  readonly packageId: string;
  readonly secretId: string;
  readonly name: string;
}

/**
 * The secrets people enter for the secret settings a package's manifest declares, in the host's
 * credential store. A value is written and read only by the host: the settings page can set, clear
 * and list the names that have one, never read a value; a package gets one only when it asks at call
 * time for a secret its manifest declares.
 */
export class PluginSecrets {
  readonly #store: CredentialStore;
  constructor(stateDirectory: string, workspaceDirectory: string) {
    this.#store = new CredentialStore(join(stateDirectory, "plugin-secrets"), workspaceDirectory);
  }
  /** The held values and their change signal, for masking. */
  get source(): CredentialStore {
    return this.#store;
  }
  #binding(key: PluginSecretKey): CredentialBinding {
    const optionsJson = JSON.stringify([key.origin, key.packageId, key.secretId, key.name]);
    return {
      provider: "plugin-secret",
      accountId: createHash("sha256").update(optionsJson).digest("hex"),
      model: key.secretId,
      kind: "plugin-secret",
      optionsJson,
    };
  }
  #records() {
    return this.#store.records().filter((entry) => entry.binding.provider === "plugin-secret");
  }
  #record(key: PluginSecretKey) {
    const { accountId } = this.#binding(key);
    return this.#records().find((entry) => entry.binding.accountId === accountId);
  }
  /** The stored value, or undefined when none was entered. */
  get(key: PluginSecretKey): string | undefined {
    const record = this.#record(key);
    if (!record) return undefined;
    if (record.secret.type !== "api-key") throw new Error("Invalid plugin secret type");
    return record.secret.apiKey;
  }
  /** The names that have a value for one secret of a package, sorted. */
  names(origin: string, packageId: string, secretId: string): readonly string[] {
    return this.#records()
      .flatMap((entry) => {
        const parts: unknown = JSON.parse(entry.binding.optionsJson ?? "[]");
        return Array.isArray(parts) &&
          parts[0] === origin &&
          parts[1] === packageId &&
          parts[2] === secretId &&
          typeof parts[3] === "string"
          ? [parts[3]]
          : [];
      })
      .toSorted((a, b) => a.localeCompare(b));
  }
  set(key: PluginSecretKey, value: string): void {
    if (!PLUGIN_SECRET_VALUE.test(value)) throw new Error("invalid plugin secret");
    this.#store.save(this.#binding(key), { type: "api-key", apiKey: value });
  }
  clear(key: PluginSecretKey): void {
    const record = this.#record(key);
    if (record) this.#store.logout(record.id);
  }
}
