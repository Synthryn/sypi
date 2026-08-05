/**
 * Secret storage via the OS credential store.
 * Backed by @napi-rs/keyring: one code path across macOS Keychain, Windows
 * Credential Manager, and Linux Secret Service. Service name is caller-supplied.
 */
/**
 * Raised when the OS credential store itself is unreachable, as opposed to a
 * secret being absent — e.g. macOS refuses without a GUI login session (ssh,
 * cron, headless). Must never be misreported as a wrong password.
 */
export class CredentialStoreUnavailableError extends Error {
  name = "CredentialStoreUnavailableError";
  constructor(cause) {
    super(
      `credential store unavailable in this context (${cause}). ` +
        `This usually means there is no interactive login session — run from an interactive SyPi session.`,
    );
  }
}
function isUnavailable(message) {
  return /user interaction is not allowed|no such keychain|keychain.*locked|platform secure storage failure|secret service|no storage/i.test(
    message,
  );
}
async function loadKeyring() {
  try {
    return await import("@napi-rs/keyring");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CredentialStoreUnavailableError(`@napi-rs/keyring failed to load: ${message}`);
  }
}
export function keyringStore() {
  return {
    async get(service, account) {
      const { AsyncEntry } = await loadKeyring();
      try {
        return await new AsyncEntry(service, account).getPassword();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (isUnavailable(message)) throw new CredentialStoreUnavailableError(message);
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
