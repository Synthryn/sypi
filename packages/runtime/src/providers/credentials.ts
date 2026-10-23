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
export interface CredentialRecord {
  id: string;
  revision: string;
  binding: CredentialBinding;
  secret: CredentialSecret;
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
function validate(record: CredentialRecord): void {
  if (
    !/^credential-[a-f0-9-]{36}$/u.test(record.id) ||
    !text(record.revision, 64) ||
    ![
      record.binding.provider,
      record.binding.accountId,
      record.binding.model,
      record.binding.kind,
    ].every((value) => text(value, 256)) ||
    (record.binding.optionsJson !== undefined && !text(record.binding.optionsJson))
  )
    throw new Error("Invalid credential metadata");
  const secret = record.secret;
  const values =
    secret.type === "api-key" ? [secret.apiKey] : [secret.accessToken, secret.refreshToken];
  if (
    !values.every((value) => text(value)) ||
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
    try {
      const value = readPrivateJson(this.path, MAX_BYTES) as
        | { version: unknown; credentials: CredentialRecord[] }
        | undefined;
      if (value === undefined) return [];
      if (
        value.version !== 1 ||
        !Array.isArray(value.credentials) ||
        value.credentials.length > 256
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
      return value.credentials;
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
  save(binding: CredentialBinding, secret: CredentialSecret): CredentialRecord {
    return withPrivateFileLock(this.path, () => {
      const records = this.records();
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
      writePrivateJsonAtomic(this.path, { version: 1, credentials: next }, MAX_BYTES);
      return record;
    });
  }
  rotate(id: string, revision: string, secret: CredentialSecret): CredentialRecord {
    return withPrivateFileLock(this.path, () => {
      const records = this.records();
      const previous = records.find((record) => record.id === id && record.revision === revision);
      if (!previous) throw new Error("Credential changed during refresh; login again");
      const record = { ...previous, revision: randomUUID(), secret };
      validate(record);
      writePrivateJsonAtomic(
        this.path,
        { version: 1, credentials: records.map((entry) => (entry.id === id ? record : entry)) },
        MAX_BYTES,
      );
      return record;
    });
  }
  logout(id: string): void {
    withPrivateFileLock(this.path, () => {
      const records = this.records().filter((record) => record.id !== id);
      writePrivateJsonAtomic(this.path, { version: 1, credentials: records }, MAX_BYTES);
    });
  }
}
