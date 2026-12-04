import { createHash } from "node:crypto";
import { join } from "node:path";
import { CredentialStore, type CredentialBinding } from "../../providers/_shared/credentials.ts";

/**
 * `token`, `Bearer` and `Bot` (Discord bots) make an Authorization header with that prefix; `plain` sends the bare secret as
 * the Authorization value; `Token token=` sends `Authorization: Token token=<secret>` (PagerDuty); `X-API-Key` and `X-Subscription-Token` (Brave Search) send the bare secret in that header; `basic` takes the secret
 * `user:token` and sends `Authorization: Basic base64(user:token)` (Jira Cloud: email and API token).
 */
export const NETWORK_SECRET_SCHEMES = [
  "token",
  "Bearer",
  "Bot",
  "Token token=",
  "plain",
  "X-API-Key",
  "X-Subscription-Token",
  "basic",
] as const;
export type NetworkSecretScheme = (typeof NETWORK_SECRET_SCHEMES)[number];

/**
 * Secrets a user stores for a network destination's `credentialReference` (for example an API
 * access token). They are read only by the network backend at send time and become one
 * Authorization header; no plugin ever sees the value.
 */
export class NetworkSecrets {
  readonly #store: CredentialStore;
  constructor(stateDirectory: string, workspaceDirectory: string) {
    this.#store = new CredentialStore(join(stateDirectory, "network"), workspaceDirectory);
  }
  /** The held values and their change signal, for masking. */
  get source(): CredentialStore {
    return this.#store;
  }
  #binding(reference: string, scheme: NetworkSecretScheme = "token"): CredentialBinding {
    const optionsJson = JSON.stringify({ reference });
    return {
      provider: "network",
      accountId: createHash("sha256").update(optionsJson).digest("hex"),
      model: scheme,
      kind: "network",
      optionsJson,
    };
  }
  #record(reference: string) {
    const binding = this.#binding(reference);
    return this.#store
      .records()
      .find(
        (entry) =>
          entry.binding.provider === "network" && entry.binding.accountId === binding.accountId,
      );
  }
  /** The header for a destination, or undefined when the user stored none. */
  header(reference: string): Readonly<Record<string, string>> | undefined {
    const record = this.#record(reference);
    if (!record) return undefined;
    if (record.secret.type !== "api-key") throw new Error("Invalid network credential type");
    const { model } = record.binding;
    if (model === "X-API-Key") return { "X-API-Key": record.secret.apiKey };
    if (model === "X-Subscription-Token") return { "X-Subscription-Token": record.secret.apiKey };
    if (model === "basic")
      return { Authorization: `Basic ${Buffer.from(record.secret.apiKey).toString("base64")}` };
    if (model === "Token token=") return { Authorization: `Token token=${record.secret.apiKey}` };
    return {
      Authorization: model === "plain" ? record.secret.apiKey : `${model} ${record.secret.apiKey}`,
    };
  }
  has(reference: string): boolean {
    return this.#record(reference) !== undefined;
  }
  set(reference: string, value: string, scheme: NetworkSecretScheme): void {
    this.#store.save(this.#binding(reference, scheme), { type: "api-key", apiKey: value });
  }
  clear(reference: string): void {
    const record = this.#record(reference);
    if (record) this.#store.logout(record.id);
  }
}
