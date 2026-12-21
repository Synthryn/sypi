import { isRecord } from "../../../protocol/src/value-guards.ts";
import type { CredentialBinding } from "../providers/_shared/credentials.ts";
import { modelsRequest } from "../providers/_shared/chat-provider.ts";
import { LoginFailure } from "../providers/_shared/login-failure.ts";
import { captureRouteSettings, splitRouteOptions } from "../providers/_shared/native-provider.ts";
import { parseOpenAiCompatibleModels } from "../providers/_shared/openai-models.ts";
import { ProviderProbeError, probeJson } from "../providers/_shared/probe.ts";
import { OPENROUTER_DEFAULT_MODEL } from "../providers/openrouter/models.ts";
import { openrouterKeyRequest } from "../providers/openrouter/usage.ts";
import { chatProvider, hostTransport, nativeProvider } from "../providers/registry.ts";

/** A keyless account sends no credential; its stored secret is an unused placeholder. */
export function isKeyless(binding: CredentialBinding): boolean {
  const descriptor = chatProvider(binding.provider);
  if (descriptor === undefined || descriptor.auth.key === "required") return false;
  if (descriptor.auth.key === "none") return true;
  try {
    const parsed: unknown = JSON.parse(binding.optionsJson ?? "{}");
    if (!isRecord(parsed)) return false;
    const dialect = parsed["chat-completions"];
    const local = isRecord(dialect) ? dialect["local"] : undefined;
    return !(isRecord(local) && local["keyed"] === true);
  } catch {
    // Unreadable options never relax the credential requirement.
    return false;
  }
}

/** The authenticated request that proves a key works, or `undefined` when the provider has none. */
function keyRequest(
  binding: CredentialBinding,
  key: string,
): { label: string; url: string; headers: Record<string, string> } | undefined {
  if (binding.provider === "openrouter")
    return { label: "OpenRouter", ...openrouterKeyRequest(key) };
  const descriptor = chatProvider(binding.provider) ?? nativeProvider(binding.provider);
  if (descriptor === undefined || descriptor.auth.key === "cloud") return undefined;
  const host = hostTransport(binding.provider);
  const request = modelsRequest(
    host?.modelsUrl === undefined
      ? descriptor
      : {
          ...descriptor,
          modelsUrl: host.modelsUrl(
            captureRouteSettings(host, splitRouteOptions(binding.optionsJson).route),
          ),
        },
    key,
    chatProvider(binding.provider)?.headers?.(binding.accountId),
  );
  return request === undefined ? undefined : { label: descriptor.label, ...request };
}

/**
 * Asks the provider whether a pasted key works before anything is stored. A refused or unreachable
 * key throws a LoginFailure naming the provider; a provider with no authenticated endpoint to ask
 * (keyless, cloud credentials, hosts without a listing) passes unchecked. Answers the first model
 * the accepted key's listing names, for an account that has not chosen one yet.
 */
export async function checkProviderKey(
  fetcher: typeof fetch,
  binding: CredentialBinding,
  key: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const listing = hostTransport(binding.provider)?.listModels;
  if (listing !== undefined && key !== "" && !isKeyless(binding)) {
    const label = chatProvider(binding.provider)?.label ?? binding.provider;
    try {
      return (await listing({ token: key, fetcher, signal }))[0]?.id;
    } catch (error) {
      if (signal?.aborted === true) throw error;
      const status =
        isRecord(error) && typeof error["status"] === "number" ? error["status"] : undefined;
      throw new LoginFailure(
        status === 401 || status === 403
          ? `${label} rejected the key (HTTP ${status})`
          : status === undefined
            ? `Couldn't reach ${label}; the key was not saved`
            : `${label} answered HTTP ${status}; the key was not saved`,
      );
    }
  }
  const request = key === "" || isKeyless(binding) ? undefined : keyRequest(binding, key);
  if (request === undefined) return undefined;
  try {
    const { json } = await probeJson(fetcher, request.url, { headers: request.headers, signal });
    // OpenRouter's key check lists nothing, and its router aliases are refused as account models;
    // the account starts on a built-in model and sign-in offers the ones it lists.
    return binding.provider === "openrouter"
      ? OPENROUTER_DEFAULT_MODEL
      : parseOpenAiCompatibleModels(json)?.[0]?.id;
  } catch (error) {
    if (!(error instanceof ProviderProbeError) || error.kind === "cancelled") throw error;
    // A 2xx with an unreadable body still accepted the key.
    if (error.kind === "malformed") return undefined;
    throw new LoginFailure(
      error.status === undefined
        ? `Couldn't reach ${request.label}; the key was not saved`
        : error.kind === "auth" || error.kind === "forbidden"
          ? `${request.label} rejected the key (HTTP ${error.status})`
          : `${request.label} answered HTTP ${error.status}; the key was not saved`,
    );
  }
}
