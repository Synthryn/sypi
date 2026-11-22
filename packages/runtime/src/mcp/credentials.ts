import { createHash } from "node:crypto";
import { join } from "node:path";
import { CredentialStore, type CredentialBinding } from "../providers/_shared/credentials.ts";
import type { McpServerSetting } from "./settings.ts";
import type { McpHttpAuthentication } from "./streamable-http-transport.ts";

export interface McpCredential {
  readonly revision: string;
  readonly authentication: McpHttpAuthentication;
}

/** Reuse private credential storage without registering MCP tokens as model accounts. */
export class McpCredentials {
  readonly #store: CredentialStore;
  constructor(stateDirectory: string, workspaceDirectory: string) {
    this.#store = new CredentialStore(join(stateDirectory, "mcp"), workspaceDirectory);
  }
  #binding(profileId: string, server: McpServerSetting): CredentialBinding {
    if (server.transport.kind !== "remote")
      throw new Error("MCP credentials require a remote server");
    const origin = new URL(server.transport.url).origin;
    const optionsJson = JSON.stringify({ profileId, serverId: server.id, origin });
    return {
      provider: "mcp",
      accountId: createHash("sha256").update(optionsJson).digest("hex"),
      model: "bearer",
      kind: "mcp",
      optionsJson,
    };
  }
  read(profileId: string, server: McpServerSetting): McpCredential | undefined {
    if (server.transport.kind !== "remote") return undefined;
    const binding = this.#binding(profileId, server);
    const record = this.#store
      .records()
      .find(
        (entry) =>
          entry.binding.provider === "mcp" &&
          entry.binding.accountId === binding.accountId &&
          entry.binding.optionsJson === binding.optionsJson,
      );
    if (!record) return undefined;
    if (record.secret.type !== "api-key") throw new Error("Invalid MCP credential type");
    return {
      revision: record.revision,
      authentication: {
        origin: new URL(server.transport.url).origin,
        header: "authorization",
        value: "Bearer " + record.secret.apiKey,
      },
    };
  }
  set(profileId: string, server: McpServerSetting, token: string): void {
    this.#store.save(this.#binding(profileId, server), { type: "api-key", apiKey: token });
  }
  clear(profileId: string, server: McpServerSetting): void {
    const binding = this.#binding(profileId, server);
    const record = this.#store
      .records()
      .find(
        (entry) =>
          entry.binding.provider === "mcp" && entry.binding.accountId === binding.accountId,
      );
    if (record) this.#store.logout(record.id);
  }
  #envBinding(profileId: string, serverId: string, name: string): CredentialBinding {
    const optionsJson = JSON.stringify({ profileId, serverId, env: name });
    return {
      provider: "mcp",
      accountId: createHash("sha256").update(optionsJson).digest("hex"),
      model: "env",
      kind: "mcp",
      optionsJson,
    };
  }
  #envRecord(binding: CredentialBinding) {
    return this.#store
      .records()
      .find(
        (entry) =>
          entry.binding.provider === "mcp" &&
          entry.binding.accountId === binding.accountId &&
          entry.binding.optionsJson === binding.optionsJson,
      );
  }
  /** The stored values of the variables a stdio server declares; a declared name without a value is left out. */
  readEnv(profileId: string, server: McpServerSetting): Readonly<Record<string, string>> {
    if (server.transport.kind !== "stdio") return {};
    const values: Record<string, string> = Object.create(null);
    for (const name of server.transport.env ?? []) {
      const record = this.#envRecord(this.#envBinding(profileId, server.id, name));
      if (!record) continue;
      if (record.secret.type !== "api-key") throw new Error("Invalid MCP credential type");
      values[name] = record.secret.apiKey;
    }
    return Object.freeze(values);
  }
  hasEnv(profileId: string, server: McpServerSetting, name: string): boolean {
    return this.#envRecord(this.#envBinding(profileId, server.id, name)) !== undefined;
  }
  setEnv(profileId: string, server: McpServerSetting, name: string, value: string): void {
    if (server.transport.kind !== "stdio" || !server.transport.env?.includes(name))
      throw new Error("MCP env values require a declared variable of a stdio server");
    this.#store.save(this.#envBinding(profileId, server.id, name), {
      type: "api-key",
      apiKey: value,
    });
  }
  /** Delete one value, or every declared one when `name` is omitted. */
  clearEnv(profileId: string, server: McpServerSetting, name?: string): void {
    const names =
      name === undefined
        ? server.transport.kind === "stdio"
          ? (server.transport.env ?? [])
          : []
        : [name];
    for (const each of names) {
      const record = this.#envRecord(this.#envBinding(profileId, server.id, each));
      if (record) this.#store.logout(record.id);
    }
  }
}
