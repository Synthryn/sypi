/**
 * jardopi-core/credentials — secret storage via the OS credential store.
 * Backed by @napi-rs/keyring: one code path across macOS Keychain, Windows
 * Credential Manager, and Linux Secret Service. Service name is caller-supplied.
 */

/** Storage for one secret, keyed by (service, account). */
export type CredentialStore = {
  get(service: string, account: string): Promise<string | undefined>;
  set(service: string, account: string, secret: string): Promise<void>;
  delete(service: string, account: string): Promise<boolean>;
};

/**
 * Raised when the OS credential store itself is unreachable, as opposed to a
 * secret being absent — e.g. macOS refuses without a GUI login session (ssh,
 * cron, headless). Must never be misreported as a wrong password.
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
