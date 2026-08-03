/**
 * Test helper resolving a provider credential for the live suites.
 *
 * Supports both API key and OAuth credentials. An expired OAuth token is
 * refreshed and written back to whatever credential file this resolves to,
 * which is why the resolved path defaults to a throwaway one: pointing a live
 * run at a developer's own credentials has to be a deliberate act, not what
 * happens when they type the command.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import type { OAuthCredentials } from "../src/auth/types.ts";
import { builtinProviders } from "../src/providers/all.ts";

/**
 * Honours the same agent-home override the product does, and otherwise names a
 * per-process path under the system temp directory — never the user's home.
 * The fallback is deliberately not created here: a missing file reads as no
 * credentials, so an unconfigured live run resolves nothing, its provider cases
 * skip, and nothing is written anywhere.
 *
 * To run the live suites against real credentials, set `SYPI_CODING_AGENT_DIR` to
 * the agent home holding them. That run reads and rewrites that file, which is
 * what was asked for.
 */
function agentDir(): string {
  const override = process.env.SYPI_CODING_AGENT_DIR;
  if (override !== undefined && override !== "") return override;
  return join(tmpdir(), `sypi-live-auth-${process.pid}`);
}

/** Resolved per call, so a suite can point a case at its own temp home. */
export function authPath(): string {
  return join(agentDir(), "auth.json");
}

type ApiKeyCredential = {
  type: "api_key";
  key: string;
};

type OAuthCredentialEntry = {
  type: "oauth";
} & OAuthCredentials;

type AuthCredential = ApiKeyCredential | OAuthCredentialEntry;

type AuthStorage = Record<string, AuthCredential>;

function loadAuthStorage(): AuthStorage {
  const path = authPath();
  if (!existsSync(path)) {
    return {};
  }
  try {
    const content = readFileSync(path, "utf-8");
    return JSON.parse(content);
  } catch {
    return {};
  }
}

function saveAuthStorage(storage: AuthStorage): void {
  const path = authPath();
  const configDir = dirname(path);
  if (!existsSync(configDir)) {
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
  }
  writeFileSync(path, JSON.stringify(storage, null, 2), "utf-8");
  chmodSync(path, 0o600);
}

/**
 * Resolve an API key for a provider from the credential file {@link authPath}
 * resolves to.
 *
 * For API key credentials, returns the key directly.
 * For OAuth credentials, returns the access token (refreshing if expired and saving back).
 *
 */
export async function resolveApiKey(provider: string): Promise<string | undefined> {
  const storage = loadAuthStorage();
  const entry = storage[provider];

  if (!entry) return undefined;

  if (entry.type === "api_key") {
    return entry.key;
  }

  if (entry.type === "oauth") {
    const oauth = builtinProviders().find((candidate) => candidate.id === provider)?.auth.oauth;
    // OAuth flows are extension-owned, so a provider may have no builtin flow
    // (e.g. anthropic is api-key-only in the builtins). The stored access
    // token is still the api key; only a refresh needs a registered flow.
    if (oauth === undefined && Date.now() >= entry.expires) return undefined;
    let credential = entry;
    if (oauth !== undefined) {
      try {
        if (Date.now() >= credential.expires) credential = await oauth.refresh(credential);
      } catch (error) {
        console.log(JSON.stringify(error));
        return undefined;
      }
    }
    storage[provider] = credential;
    saveAuthStorage(storage);
    return oauth !== undefined ? (await oauth.toAuth(credential)).apiKey : credential.access;
  }

  return undefined;
}
