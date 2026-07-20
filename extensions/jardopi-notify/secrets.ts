/**
 * jardopi-notify/secrets — the ntfy bearer token in the OS keyring, never the
 * profile JSON (T-276).
 *
 * The token is a secret, so it lives in the platform credential store via
 * @napi-rs/keyring (bindings to keyring-rs): one code path across macOS Keychain,
 * Windows Credential Manager and Linux Secret Service. The module is loaded lazily
 * (L7: no build step) and every failure is fail-quiet — a missing entry, a locked
 * or headless keychain, or a load failure all read back as "no token", so the push
 * simply skips and never errors the turn.
 */

/** A single-secret keyring surface, keyed by a fixed (service, account). */
export type TokenStore = {
  /** The stored token, or undefined when absent OR the store is unreachable. */
  get(): Promise<string | undefined>;
  /** Store (or overwrite) the token; may reject when the store is unwritable. */
  set(secret: string): Promise<void>;
};

/** Namespaces the keyring entry — one ntfy token per machine/login. */
const NTFY_SERVICE = "jardopi-notify";
const NTFY_ACCOUNT = "ntfy-token";

type KeyringModule = {
  AsyncEntry: new (
    service: string,
    username: string,
  ) => {
    getPassword(): Promise<string | undefined>;
    setPassword(password: string): Promise<void>;
  };
};

async function loadKeyring(): Promise<KeyringModule> {
  return (await import("@napi-rs/keyring")) as unknown as KeyringModule;
}

/** The real OS-keyring-backed token store. */
export function keyringTokenStore(): TokenStore {
  return {
    async get() {
      try {
        const { AsyncEntry } = await loadKeyring();
        return await new AsyncEntry(NTFY_SERVICE, NTFY_ACCOUNT).getPassword();
      } catch {
        // A missing entry, a locked/headless keychain, or a failed native load all
        // mean "no usable token here" — the caller skips the push, never throws.
        return undefined;
      }
    },
    async set(secret) {
      const { AsyncEntry } = await loadKeyring();
      await new AsyncEntry(NTFY_SERVICE, NTFY_ACCOUNT).setPassword(secret);
    },
  };
}
