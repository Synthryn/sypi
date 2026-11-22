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
}
