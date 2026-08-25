import { join } from "node:path";
import { type EffectiveProfileOptions, isProfileName, resolveProfileName } from "./profile.ts";

import { type JsonObject, readAtomicStateObject, updateAtomicStateObject } from "./atomic-state.ts";

const STATE_VERSION = 1;
const DOMAIN_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/i;
const MIGRATION_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

interface ProfileStateDocument {
  readonly version: 1;
  readonly profiles: JsonObject;
  readonly migrations: JsonObject;
}

export interface ProfileScopedStateOptions<T> extends EffectiveProfileOptions {
  readonly domain: string;
  readonly decode: (value: unknown) => T | undefined;
  readonly storage?: ProfileStateStorage;
}

export type ProfileStateStorage = "shared" | "profile";

export interface ProfileStateMigrationResult {
  readonly ran: boolean;
  readonly imported: number;
}

function validateIdentifier(value: string, pattern: RegExp, label: string): void {
  if (!pattern.test(value)) throw new Error(`invalid ${label} ${JSON.stringify(value)}`);
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function statePath(agentDir: string, domain: string): string {
  validateIdentifier(domain, DOMAIN_PATTERN, "state domain");
  return join(agentDir, `${domain}.json`);
}

function profileStatePath(agentDir: string, profile: string, domain: string): string {
  if (!isProfileName(profile)) throw new Error(`invalid profile name ${JSON.stringify(profile)}`);
  validateIdentifier(domain, DOMAIN_PATTERN, "state domain");
  return join(agentDir, "profiles", profile, "state", `${domain}.json`);
}

function validateStorage(storage: ProfileStateStorage | undefined): ProfileStateStorage {
  if (storage === undefined) return "shared";
  if (storage === "shared" || storage === "profile") return storage;
  throw new Error(`invalid profile state storage ${JSON.stringify(storage)}`);
}

function parseDocument(raw: JsonObject | undefined, path: string): ProfileStateDocument {
  if (raw === undefined) {
    return { version: STATE_VERSION, profiles: {}, migrations: {} };
  }
  if (raw["version"] !== STATE_VERSION) {
    throw new Error(`invalid profile state ${path}: expected version ${STATE_VERSION}`);
  }
  const profiles = raw["profiles"];
  const migrations = raw["migrations"];
  if (!isJsonObject(profiles)) {
    throw new Error(`invalid profile state ${path}: expected profiles object`);
  }
  if (!isJsonObject(migrations)) {
    throw new Error(`invalid profile state ${path}: expected migrations object`);
  }
  return { version: STATE_VERSION, profiles, migrations };
}

function serializeDocument(document: ProfileStateDocument): JsonObject {
  return {
    version: document.version,
    profiles: document.profiles,
    migrations: document.migrations,
  };
}

export class ProfileScopedState<T> {
  readonly #options: ProfileScopedStateOptions<T>;
  readonly #storage: ProfileStateStorage;
  readonly #sharedPath: string;

  constructor(options: ProfileScopedStateOptions<T>) {
    this.#options = { ...options };
    this.#storage = validateStorage(options.storage);
    this.#sharedPath = statePath(options.agentDir, options.domain);
  }

  get path(): string {
    return this.#path();
  }

  #path(): string {
    if (this.#storage === "shared") return this.#sharedPath;
    return profileStatePath(
      this.#options.agentDir,
      resolveProfileName(this.#options),
      this.#options.domain,
    );
  }

  read(): T | undefined {
    const path = this.#path();
    const document = parseDocument(readAtomicStateObject(path), path);
    return this.#options.decode(document.profiles[resolveProfileName(this.#options)]);
  }

  write(value: T): void {
    const decoded = this.#options.decode(value);
    if (decoded === undefined)
      throw new Error(`invalid value for profile state ${this.#options.domain}`);
    const profile = resolveProfileName(this.#options);
    const path = this.#path();
    updateAtomicStateObject(path, (raw) => {
      const current = parseDocument(raw, path);
      return serializeDocument({
        ...current,
        profiles: { ...current.profiles, [profile]: decoded },
      });
    });
  }

  update(update: (current: T | undefined) => T): T {
    const profile = resolveProfileName(this.#options);
    const path = this.#path();
    let result: T | undefined;
    updateAtomicStateObject(path, (raw) => {
      const current = parseDocument(raw, path);
      const next = update(this.#options.decode(current.profiles[profile]));
      result = this.#options.decode(next);
      if (result === undefined)
        throw new Error(`invalid value for profile state ${this.#options.domain}`);
      return serializeDocument({
        ...current,
        profiles: { ...current.profiles, [profile]: result },
      });
    });
    if (result === undefined) throw new Error(`profile state update did not produce a value`);
    return result;
  }

  migrateOnce(
    migration: string,
    loadCandidates: () => Readonly<Record<string, unknown>>,
  ): ProfileStateMigrationResult {
    validateIdentifier(migration, MIGRATION_PATTERN, "profile state migration");
    const path = this.#path();
    let result: ProfileStateMigrationResult = { ran: false, imported: 0 };
    updateAtomicStateObject(path, (raw) => {
      const current = parseDocument(raw, path);
      if (current.migrations[migration] === true) return serializeDocument(current);

      const profiles = { ...current.profiles };
      let imported = 0;
      for (const [profile, candidate] of Object.entries(loadCandidates())) {
        if (!isProfileName(profile) || Object.hasOwn(profiles, profile)) continue;
        const decoded = this.#options.decode(candidate);
        if (decoded === undefined) continue;
        profiles[profile] = decoded;
        imported += 1;
      }
      result = { ran: true, imported };
      return serializeDocument({
        ...current,
        profiles,
        migrations: { ...current.migrations, [migration]: true },
      });
    });
    return result;
  }
}
