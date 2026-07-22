/**
 * jardopi-core/credentials — secret storage via the OS credential store.
 *
 * Lifted from jardopi-mysql (T-098): free of any extension-specific types so
 * it can be shared (L1 means sharing must go through core). The service name is
 * caller-supplied — keep it that way; a hardcoded service turns the shared
 * store back into a single-extension one.
 *
 * Backed by @napi-rs/keyring (bindings to keyring-rs): one code path across
 * macOS Keychain, Windows Credential Manager and Linux Secret Service. Loaded
 * lazily (L7: no build step; matches jardopi-memory/embed.ts).
 *
 * A future Vaultwarden/`bw` backend could slot in — the interface exists for
 * it, but do not add one speculatively.
 */

/** Storage for one secret, keyed by (service, account). */
export type CredentialStore = {
  get(service: string, account: string): Promise<string | undefined>;
  set(service: string, account: string, secret: string): Promise<void>;
  delete(service: string, account: string): Promise<boolean>;
};

/**
 * Raised when the OS credential store cannot be reached at all — as opposed to
 * a secret simply being absent.
 *
 * This is a real, routinely-hit case, not a theoretical one: the macOS Security
 * framework refuses with "User interaction is not allowed" whenever there is no
 * GUI login session (ssh, cron, a headless subagent, a sandboxed tool call).
 * It must never be reported as a wrong password or a failed connection — that
 * misdiagnosis costs real debugging time.
 */
export class CredentialStoreUnavailableError extends Error {
  override name = "CredentialStoreUnavailableError";
  constructor(cause: string) {
    super(
      `credential store unavailable in this context (${cause}). ` +
        `This usually means there is no interactive login session — run from an interactive Pi session.`,
    );
  }
}

/** Heuristic for "the store itself is unreachable", vs. "no such secret". */
function isUnavailable(message: string): boolean {
  return /user interaction is not allowed|no such keychain|keychain.*locked|platform secure storage failure|secret service|no storage/i.test(
    message,
  );
}

type KeyringModule = {
  AsyncEntry: new (
    service: string,
    username: string,
  ) => {
    getPassword(): Promise<string | undefined>;
    setPassword(password: string): Promise<void>;
    deleteCredential(): Promise<boolean>;
  };
};

async function loadKeyring(): Promise<KeyringModule> {
  try {
    return (await import("@napi-rs/keyring")) as unknown as KeyringModule;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CredentialStoreUnavailableError(`@napi-rs/keyring failed to load: ${message}`);
  }
}

/** The OS-keyring-backed store. */
export function keyringStore(): CredentialStore {
  return {
    async get(service, account) {
      const { AsyncEntry } = await loadKeyring();
      try {
        return await new AsyncEntry(service, account).getPassword();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (isUnavailable(message)) throw new CredentialStoreUnavailableError(message);
        // keyring-rs reports a missing entry as an error; that is not a failure.
        return undefined;
      }
    },
    async set(service, account, secret) {
      const { AsyncEntry } = await loadKeyring();
      try {
        await new AsyncEntry(service, account).setPassword(secret);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (isUnavailable(message)) throw new CredentialStoreUnavailableError(message);
        throw new Error(`could not store credential for '${account}': ${message}`, {
          cause: error,
        });
      }
    },
    async delete(service, account) {
      const { AsyncEntry } = await loadKeyring();
      try {
        return await new AsyncEntry(service, account).deleteCredential();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (isUnavailable(message)) throw new CredentialStoreUnavailableError(message);
        return false;
      }
    },
  };
}
