import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  openPrivateSubdirectory,
  readPrivateJson,
  withPrivateFileLock,
  writePrivateJsonAtomic,
} from "../storage/private-files.ts";

export type OAuthProvider = "anthropic" | "openai-codex";
export interface CredentialBinding {
  provider: string;
  accountId: string;
  model: string;
  kind: string;
  optionsJson?: string;
}
export type CredentialSecret =
  | { type: "api-key"; apiKey: string }
  | { type: "oauth"; accessToken: string; refreshToken: string; expiresAt: number };
export interface CredentialIdentity {
  id: string;
  binding: CredentialBinding;
}
export interface CredentialRecord extends CredentialIdentity {
  revision: string;
  secret: CredentialSecret;
}
interface CredentialFile {
  version: 1;
  credentials: CredentialRecord[];
  identities: CredentialIdentity[];
}
const MAX_BYTES = 1_048_576;
function text(value: unknown, max = 16_384): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= max &&
    /^[\x20-\x7e]+$/u.test(value)
  );
}
function validateIdentity(record: CredentialIdentity): void {
  if (
    !/^credential-[a-f0-9-]{36}$/u.test(record.id) ||
    ![
      record.binding.provider,
      record.binding.accountId,
      record.binding.model,
      record.binding.kind,
    ].every((value) => text(value, 256)) ||
    (record.binding.optionsJson !== undefined && !text(record.binding.optionsJson))
  )
    throw new Error("Invalid credential metadata");
}
function validate(record: CredentialRecord): void {
  validateIdentity(record);
  if (!text(record.revision, 64)) throw new Error("Invalid credential revision");
  const secret = record.secret;
  const values =
    secret.type === "api-key" ? [secret.apiKey] : [secret.accessToken, secret.refreshToken];
  if (
    !values.every((value) => text(value) && !value.includes(" ")) ||
    (secret.type !== "api-key" &&
      (secret.type !== "oauth" || !Number.isSafeInteger(secret.expiresAt) || secret.expiresAt <= 0))
  )
    throw new Error("Invalid credential token set");
  if (values.some((value) => JSON.stringify(record.binding).includes(value)))
    throw new Error("Credential metadata must not contain secret bytes");
}

/** Only this file contains secrets; profile bindings contain random credential IDs. */
export class CredentialStore {
  readonly path: string;
  constructor(stateDirectory: string, workspaceDirectory: string) {
    this.path = join(
      openPrivateSubdirectory(stateDirectory, workspaceDirectory, "auth"),
      "auth.json",
    );
    this.records();
  }
  records(): CredentialRecord[] {
    return this.read().credentials;
  }
  identities(): CredentialIdentity[] {
    return this.read().identities;
  }
  private read(): CredentialFile {
    try {
      const value = readPrivateJson(this.path, MAX_BYTES) as CredentialFile | undefined;
      if (value === undefined) return { version: 1, credentials: [], identities: [] };
      if (
        value.version !== 1 ||
        !Array.isArray(value.credentials) ||
        value.credentials.length > 256 ||
        !Array.isArray(value.identities) ||
        value.identities.length > 4096
      )
        throw new Error("schema");
      const ids = new Set<string>();
      const accounts = new Set<string>();
      for (const record of value.credentials) {
        validate(record);
        const account = JSON.stringify([record.binding.provider, record.binding.accountId]);
        if (ids.has(record.id) || accounts.has(account)) throw new Error("duplicate");
        ids.add(record.id);
        accounts.add(account);
      }
      for (const identity of value.identities) validateIdentity(identity);
      return value;
    } catch {
      throw new Error(
        "Cannot read private credential file; check ownership, permissions and format",
      );
    }
  }
  get(id: string): CredentialRecord {
    const record = this.records().find((entry) => entry.id === id);
    if (!record) throw new Error("Credential is logged out or unavailable");
    return record;
  }
  private publish(credentials: CredentialRecord[], identities: CredentialIdentity[]): void {
    if (credentials.length > 256 || identities.length > 4096)
      throw new Error("Credential file capacity exceeded");
    const metadata = JSON.stringify(identities);
    for (const record of credentials) {
      validate(record);
      const values =
        record.secret.type === "api-key"
          ? [record.secret.apiKey]
          : [record.secret.accessToken, record.secret.refreshToken];
      if (
        values.some(
          (value) =>
            metadata.includes(value) || metadata.includes(JSON.stringify(value).slice(1, -1)),
        )
      )
        throw new Error("Credential metadata must not contain secret bytes");
    }
    writePrivateJsonAtomic(this.path, { version: 1, credentials, identities }, MAX_BYTES);
  }
  save(binding: CredentialBinding, secret: CredentialSecret): CredentialRecord {
    return withPrivateFileLock(this.path, () => {
      const file = this.read();
      const records = file.credentials;
      const previous = records.find(
        (record) =>
          record.binding.provider === binding.provider &&
          record.binding.accountId === binding.accountId,
      );
      const record: CredentialRecord = {
        id: previous?.id ?? `credential-${randomUUID()}`,
        revision: randomUUID(),
        binding,
        secret,
      };
      validate(record);
      const next = records.filter((entry) => entry.id !== record.id);
      next.push(record);
      const identity = { id: record.id, binding: record.binding };
      if (!file.identities.some((entry) => JSON.stringify(entry) === JSON.stringify(identity)))
        file.identities.push(identity);
      this.publish(next, file.identities);
      return record;
    });
  }
  rotate(id: string, revision: string, secret: CredentialSecret): CredentialRecord {
    return withPrivateFileLock(this.path, () => {
      const file = this.read();
      const records = file.credentials;
      const previous = records.find((record) => record.id === id && record.revision === revision);
      if (!previous) throw new Error("Credential changed during refresh; login again");
      const record = { ...previous, revision: randomUUID(), secret };
      validate(record);
      this.publish(
        records.map((entry) => (entry.id === id ? record : entry)),
        file.identities,
      );
      return record;
    });
  }
  logout(id: string): void {
    withPrivateFileLock(this.path, () => {
      const file = this.read();
      this.publish(
        file.credentials.filter((record) => record.id !== id),
        file.identities,
      );
    });
  }
}
