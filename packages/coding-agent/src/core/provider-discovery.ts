export interface ProviderCatalogEntry {
  readonly provider: string;
  readonly id: string;
}

export interface ProviderDiscoveryOptions {
  readonly provider: string;
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch?: typeof globalThis.fetch;
}

export class ProviderDiscoveryError extends Error {
  public override readonly name = "ProviderDiscoveryError";
}

function modelsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/u, "");
  if (trimmed.length === 0) throw new ProviderDiscoveryError("provider base URL is empty");
  return `${trimmed}/models`;
}

/** Read an authenticated provider's OpenAI-compatible model list. */
export async function discoverProviderModels(
  options: ProviderDiscoveryOptions,
): Promise<readonly ProviderCatalogEntry[]> {
  const apiKey = options.apiKey?.trim();
  if (apiKey === undefined || apiKey.length === 0) return [];
  const response = await (options.fetch ?? globalThis.fetch)(modelsUrl(options.baseUrl), {
    headers: { ...options.headers, authorization: `Bearer ${apiKey}` },
  });
  if (!response.ok)
    throw new ProviderDiscoveryError(`provider model list answered ${response.status}`);
  const payload: unknown = await response.json();
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new ProviderDiscoveryError("provider model list was not an object");
  }
  const data = (payload as Record<string, unknown>)["data"];
  if (!Array.isArray(data))
    throw new ProviderDiscoveryError("provider model list has no data array");
  return data.flatMap((entry): ProviderCatalogEntry[] => {
    if (entry === null || typeof entry !== "object") return [];
    const id = (entry as Record<string, unknown>)["id"];
    return typeof id === "string" && id.length > 0 ? [{ provider: options.provider, id }] : [];
  });
}
