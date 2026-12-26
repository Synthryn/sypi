import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, statSync, writeSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { describeCustomProvider } from "../providers/custom-file/descriptors.ts";
import {
  MAX_FILE_BYTES,
  parseCustomProviders,
  type CustomKeyRef,
  type CustomProviderEntry,
  type ParsedCustomFile,
} from "../providers/custom-file/parse.ts";
import { LoginFailure } from "../providers/_shared/login-failure.ts";
import { setCustomProviders } from "../providers/custom-file/state.ts";
import {
  bearerToken,
  type CredentialBinding,
  type CredentialRecord,
  type CredentialSecret,
  type CredentialStore,
} from "../providers/_shared/credentials.ts";

/** The account every custom entry is stored under; one per provider id. */
const ACCOUNT = "custom-file";

type Described = ReturnType<typeof describeCustomProvider> & { entry: CustomProviderEntry };
const publish = (kept: readonly Described[]): void =>
  setCustomProviders(
    kept.flatMap(({ chat }) => (chat === undefined ? [] : [chat])),
    kept.flatMap(({ native }) => (native === undefined ? [] : [native])),
  );

const PATH_MESSAGE = "The providers file path must be absolute";
const STARTER = `{\n  "providers": []\n}\n`;

export interface CustomFileStatus {
  readonly enabled: boolean;
  readonly path: string;
  /** Ids of the providers the file defines and the runtime accepted. */
  readonly loaded: readonly string[];
  /** Why an entry (or the file) was refused; everything else still loaded. */
  readonly problems: readonly string[];
}

/** The part of the account service this file needs. */
interface Accounts {
  readonly auth: { readonly store: CredentialStore };
  binding(
    input: { provider: string; accountId: string; model: string; optionsJson: string },
    keyed: boolean,
  ): CredentialBinding;
}

/**
 * The user's own providers file: custom endpoints with their models and key references. It is read
 * only from the path the person's own settings name; each valid entry becomes a provider and one
 * stored account, and a reload brings both in line with the file.
 */
export class CustomProviderFile {
  private enabled = false;
  private path = "";
  private loaded: readonly string[] = [];
  private problems: readonly string[] = [];
  /** Whether a loaded entry copies its key from another stored account. */
  private borrows = false;
  private reloading = false;

  private readonly accounts: Accounts;
  private readonly env: NodeJS.ProcessEnv;
  /** Ids of the built-in providers, which a custom id may never take. */
  private readonly reserved: ReadonlySet<string>;

  constructor(accounts: Accounts, env: NodeJS.ProcessEnv, reserved: ReadonlySet<string>) {
    this.accounts = accounts;
    this.env = env;
    this.reserved = reserved;
    // A copied key follows its source: a rotation updates the copy, a logout removes it.
    accounts.auth.store.onChange(() => {
      if (!this.borrows || this.reloading) return;
      // The credential itself is already stored; a failed follow-up reload must not fail that write.
      try {
        this.reload();
      } catch (error) {
        this.problems = [
          `Could not reload ${this.path}: ${error instanceof Error ? error.message : String(error)}`,
        ];
      }
    });
  }

  status(): CustomFileStatus {
    return {
      enabled: this.enabled,
      path: this.path,
      loaded: this.loaded,
      problems: this.problems,
    };
  }

  /** Applies the settings (`providers.customFile`, the path) and reloads the file. */
  configure(enabled: boolean, path: string): CustomFileStatus {
    this.enabled = enabled;
    this.path = path;
    return this.reload();
  }

  /** Creates the file with an empty provider list when it is missing, so an editor can open it. */
  open(): CustomFileStatus {
    if (!this.enabled) throw new LoginFailure("Turn on providers.customFile first");
    if (!isAbsolute(this.path)) throw new LoginFailure(PATH_MESSAGE);
    try {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      const fd = openSync(this.path, "wx", 0o600);
      try {
        writeSync(fd, STARTER);
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST"))
        throw new LoginFailure("The providers file could not be created", { cause: error });
    }
    return this.reload();
  }

  reload(): CustomFileStatus {
    this.reloading = true;
    try {
      return this.apply();
    } finally {
      this.reloading = false;
    }
  }

  private apply(): CustomFileStatus {
    const entries: CustomProviderEntry[] = [];
    let problems: string[] = [];
    if (this.enabled) {
      const read = this.read();
      problems = [...read.problems];
      // A file that fails as a whole says nothing about the entries; what was loaded stays.
      if (read.refused) {
        this.problems = problems;
        return this.status();
      }
      entries.push(...read.entries);
    }
    // Providers must be registered before their accounts can be bound.
    const described = entries.map((entry) => ({ entry, ...describeCustomProvider(entry) }));
    publish(described);
    const kept = described.filter(({ entry }) => {
      try {
        this.sync(entry);
        return true;
      } catch (error) {
        problems.push(
          `providers "${entry.id}" skipped: ${error instanceof Error ? error.message : "could not be set up"}`,
        );
        return false;
      }
    });
    publish(kept);
    const ids = new Set(kept.map(({ entry }) => entry.id));
    const store = this.accounts.auth.store;
    for (const identity of store.identities())
      if (
        identity.binding.accountId === ACCOUNT &&
        !this.reserved.has(identity.binding.provider) &&
        !ids.has(identity.binding.provider)
      )
        store.logout(identity.id);
    this.loaded = [...ids];
    this.borrows = kept.some(({ entry }) => entry.key !== undefined && "credential" in entry.key);
    this.problems = problems;
    return this.status();
  }

  private read(): ParsedCustomFile {
    try {
      if (!isAbsolute(this.path)) throw new Error(PATH_MESSAGE);
      const size = statSync(this.path).size;
      if (size > MAX_FILE_BYTES)
        return {
          entries: [],
          problems: [`${this.path} is larger than ${MAX_FILE_BYTES} bytes`],
          refused: true,
        };
      return parseCustomProviders(readFileSync(this.path, "utf8"), this.reserved);
    } catch (error) {
      // A file that does not exist yet is the normal "none defined" state.
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return { entries: [], problems: [] };
      return {
        entries: [],
        problems: [error instanceof Error ? error.message : "the providers file is unreadable"],
        refused: true,
      };
    }
  }

  private resolveKey(ref: CustomKeyRef): string {
    if ("env" in ref) {
      const value = this.env[ref.env];
      if (value === undefined || value === "")
        throw new Error(`environment variable ${ref.env} is not set`);
      return value;
    }
    const store = this.accounts.auth.store;
    const slash = ref.credential.indexOf("/");
    const provider = ref.credential.slice(0, slash);
    const accountId = ref.credential.slice(slash + 1);
    const found = store
      .identities()
      .find((item) => item.binding.provider === provider && item.binding.accountId === accountId);
    if (found === undefined) throw new Error(`no stored account "${ref.credential}"`);
    const record: CredentialRecord = store.get(found.id);
    // A subscription token is never handed to another host.
    const key = record.secret.type === "api-key" ? bearerToken(record.secret) : undefined;
    if (key === undefined) throw new Error(`stored account "${ref.credential}" holds no API key`);
    return key;
  }

  /** Brings the entry's stored account in line with it, keeping the model the person chose. */
  private sync(entry: CustomProviderEntry): void {
    const store = this.accounts.auth.store;
    const keyed = entry.key !== undefined;
    const apiKey = entry.key === undefined ? randomUUID() : this.resolveKey(entry.key);
    const existing = store
      .identities()
      .find((item) => item.binding.provider === entry.id && item.binding.accountId === ACCOUNT);
    const model =
      existing !== undefined && entry.models.some(({ id }) => id === existing.binding.model)
        ? existing.binding.model
        : (entry.models[0]?.id ?? "");
    const binding = this.accounts.binding(
      { provider: entry.id, accountId: ACCOUNT, model, optionsJson: "" },
      keyed,
    );
    const secret: CredentialSecret = { type: "api-key", apiKey };
    if (entry.key !== undefined && "env" in entry.key) {
      store.hold(binding, secret, entry.key.env);
      return;
    }
    if (
      existing !== undefined &&
      JSON.stringify(existing.binding) === JSON.stringify(binding) &&
      (!keyed ||
        (!store.fromEnv(existing.id) && bearerToken(store.get(existing.id).secret) === apiKey))
    )
      return;
    store.save(binding, secret);
  }
}
