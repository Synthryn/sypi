import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  CredentialStore,
  secretValues,
  type CredentialBinding,
} from "../providers/_shared/credentials.ts";
import type { SecretSource } from "../redaction/redactor.ts";
import type { McpServerSetting } from "./settings.ts";
import { decodeGrant, encodeGrant, type McpOAuthGrant } from "./oauth-grant.ts";
import type { McpHttpAuthentication } from "./http-transport-shared.ts";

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
  /** Every held value, including the tokens inside an OAuth grant, for masking only. */
  get source(): SecretSource {
    return {
      values: () =>
        this.#store.heldRecords().flatMap((record) =>
          secretValues(record.secret).flatMap((value) => {
            const grant = decodeGrant(value);
            return grant === undefined
              ? [value]
              : [
                  value,
                  grant.accessToken,
                  ...(grant.refreshToken ? [grant.refreshToken] : []),
                  ...(grant.clientSecret ? [grant.clientSecret] : []),
                ];
          }),
        ),
      onChange: (listener) => this.#store.onChange(listener),
    };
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
  #record(profileId: string, server: McpServerSetting) {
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
      secret: record.secret.apiKey,
      origin: new URL(server.transport.url).origin,
    };
  }
  read(profileId: string, server: McpServerSetting): McpCredential | undefined {
    if (server.transport.kind !== "remote") return undefined;
    const record = this.#record(profileId, server);
    const headers: Record<string, string> = Object.create(null);
    const revisions: string[] = [];
    if (record) {
      const grant = decodeGrant(record.secret);
      headers["authorization"] = "Bearer " + (grant?.accessToken ?? record.secret);
      revisions.push(record.revision);
    }
    for (const name of server.transport.headers ?? []) {
      const stored = this.#headerRecord(this.#headerBinding(profileId, server, name));
      if (!stored) continue;
      if (stored.secret.type !== "api-key") throw new Error("Invalid MCP credential type");
      headers[name] = stored.secret.apiKey;
      revisions.push(`${name}=${stored.revision}`);
    }
    if (revisions.length === 0) return undefined;
    return {
      revision: revisions.join(","),
      authentication: {
        origin: new URL(server.transport.url).origin,
        headers: Object.freeze(headers),
      },
    };
  }
  /** Whether a bearer token or sign-in is stored, apart from any configured headers. */
  hasToken(profileId: string, server: McpServerSetting): boolean {
    return this.#record(profileId, server) !== undefined;
  }
  /** The OAuth grant stored for the server, when the credential is a sign-in and not a pasted token. */
  readGrant(profileId: string, server: McpServerSetting): McpOAuthGrant | undefined {
    const record = this.#record(profileId, server);
    return record === undefined ? undefined : decodeGrant(record.secret);
  }
  /** A sign-in replaces any pasted token, and a pasted token replaces a sign-in. */
  saveGrant(profileId: string, server: McpServerSetting, grant: McpOAuthGrant): void {
    this.set(profileId, server, encodeGrant(grant));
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
  #headerBinding(profileId: string, server: McpServerSetting, name: string): CredentialBinding {
    if (server.transport.kind !== "remote")
      throw new Error("MCP header values require a remote server");
    // Bound to the endpoint's origin: pointing the server elsewhere drops the values.
    const optionsJson = JSON.stringify({
      profileId,
      serverId: server.id,
      origin: new URL(server.transport.url).origin,
      header: name.toLowerCase(),
    });
    return {
      provider: "mcp",
      accountId: createHash("sha256").update(optionsJson).digest("hex"),
      model: "header",
      kind: "mcp",
      optionsJson,
    };
  }
  #headerRecord(binding: CredentialBinding) {
    return this.#envRecord(binding);
  }
  hasHeader(profileId: string, server: McpServerSetting, name: string): boolean {
    return (
      server.transport.kind === "remote" &&
      this.#headerRecord(this.#headerBinding(profileId, server, name)) !== undefined
    );
  }
  setHeader(profileId: string, server: McpServerSetting, name: string, value: string): void {
    if (server.transport.kind !== "remote" || !server.transport.headers?.includes(name))
      throw new Error("MCP header values require a declared header of a remote server");
    this.#store.save(this.#headerBinding(profileId, server, name), {
      type: "api-key",
      apiKey: value,
    });
  }
  /** Delete one value, or every declared one when `name` is omitted. */
  clearHeaders(profileId: string, server: McpServerSetting, name?: string): void {
    if (server.transport.kind !== "remote") return;
    for (const each of name === undefined ? (server.transport.headers ?? []) : [name]) {
      const record = this.#headerRecord(this.#headerBinding(profileId, server, each));
      if (record) this.#store.logout(record.id);
    }
  }
}
