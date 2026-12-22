import { finiteNumber } from "../_shared/limit-windows.ts";
import type { ProviderModelInfo } from "../_shared/model-info.ts";
import { ProviderProbeError, probeJson } from "../_shared/probe.ts";
import { object } from "../_shared/wire-values.ts";

/** The model a new OpenRouter account starts on; its listing already names every other. */
export const OPENROUTER_DEFAULT_MODEL = "anthropic/claude-sonnet-4.5";

/** Every model the router serves; needs no key. */
const MODELS_URL = "https://openrouter.ai/api/v1/models";
/** The models the account's provider settings allow. */
const USER_MODELS_URL = "https://openrouter.ai/api/v1/models/user";

/** The full listing runs near a megabyte and grows with every model the router adds. */
const MODELS_MAX_BYTES = 16 * 1024 * 1024;

export function openrouterModelsRequest(apiKey: string): {
  url: string;
  headers: Record<string, string>;
  maxBytes: number;
} {
  return {
    url: USER_MODELS_URL,
    headers: { accept: "application/json", authorization: `Bearer ${apiKey}` },
    maxBytes: MODELS_MAX_BYTES,
  };
}

/** Why an account lists fewer models than the router serves, and the ones it leaves out. */
export interface OpenRouterNarrowing {
  readonly notice: string;
  readonly models: readonly string[];
}

/** The effort levels a router model that takes `reasoning` is offered. */
const OPENROUTER_EFFORTS: readonly string[] = ["minimal", "low", "medium", "high"];

const LISTING_TTL_MS = 10 * 60 * 1000;
/** Failures that are the person's to fix; anything else falls back to a listing they can use. */
const SURFACED_FAILURES: readonly string[] = [
  "auth",
  "forbidden",
  "cancelled",
  "rate-limit",
  "payment",
];

/** The router's last listings: a megabyte is not refetched each time a picker opens. */
export class OpenRouterListings {
  private readonly listings = new Map<string, { at: number; models: ProviderModelInfo[] }>();
  private everything: { at: number; ids: ReadonlySet<string> } | undefined;
  private readonly narrowings = new Map<string, OpenRouterNarrowing>();

  private readonly fetcher: typeof fetch;

  constructor(fetcher: typeof fetch) {
    this.fetcher = fetcher;
  }

  /** The models `accountId` may use; `load` answers the account's listing document. */
  async models(
    accountId: string,
    signal: AbortSignal | undefined,
    load: () => Promise<unknown>,
  ): Promise<ProviderModelInfo[]> {
    const cached = this.listings.get(accountId);
    if (cached !== undefined && Date.now() - cached.at < LISTING_TTL_MS) return [...cached.models];
    const [listed, everything] = await Promise.allSettled([
      load().then(
        (json) =>
          parseOpenRouterModels(json) ?? Promise.reject(new ProviderProbeError("malformed")),
      ),
      this.allIds(signal),
    ]);
    if (listed.status === "rejected") {
      const error: unknown = listed.reason;
      if (!(error instanceof ProviderProbeError) || SURFACED_FAILURES.includes(error.kind))
        throw error;
      return [...(cached?.models ?? [])];
    }
    const models = listed.value;
    this.listings.set(accountId, { at: Date.now(), models: [...models] });
    if (everything.status === "fulfilled" && everything.value !== undefined) {
      const allowed = new Set(models.map((model) => model.id));
      const withheld = [...everything.value].filter((id) => !allowed.has(id));
      if (withheld.length === 0) this.narrowings.delete(accountId);
      else
        this.narrowings.set(accountId, {
          notice: `Showing the ${models.length} models your OpenRouter account allows. Change providers at openrouter.ai/settings/privacy`,
          models: withheld,
        });
    }
    return models;
  }

  /** What the account's last listing left out of the router's, when it left anything out. */
  narrowing(accountId: string): OpenRouterNarrowing | undefined {
    return this.narrowings.get(accountId);
  }

  /**
   * The router's full listing, asked without a key so no account setting narrows it. It is the
   * same for every account; a failed fetch keeps the last one.
   */
  private async allIds(signal: AbortSignal | undefined): Promise<ReadonlySet<string> | undefined> {
    if (this.everything !== undefined && Date.now() - this.everything.at < LISTING_TTL_MS)
      return this.everything.ids;
    try {
      const { json } = await probeJson(this.fetcher, MODELS_URL, {
        headers: { accept: "application/json" },
        maxBytes: MODELS_MAX_BYTES,
        signal,
      });
      const models = parseOpenRouterModels(json);
      if (models !== undefined)
        this.everything = { at: Date.now(), ids: new Set(models.map((model) => model.id)) };
    } catch {
      // Without the full listing nothing is said about narrowing; the account's own list still shows.
    }
    return this.everything?.ids;
  }
}

function perMillion(value: unknown): number | null {
  const price = finiteNumber(value);
  return price === null || price < 0 ? null : Math.round(price * 1e6 * 1e4) / 1e4;
}

/**
 * Catalog with capabilities. Tool support and vision come from the listing's own
 * `supported_parameters` and input modalities; a model that takes `reasoning` (or its
 * `include_reasoning`/`reasoning_effort` forms) offers the router's effort levels.
 * Router aliases (`openrouter/...`) and `:online` variants are skipped because the adapter
 * refuses them.
 */
export function parseOpenRouterModels(json: unknown): ProviderModelInfo[] | undefined {
  const data = object(json)?.["data"];
  if (!Array.isArray(data)) return undefined;
  const models: ProviderModelInfo[] = [];
  for (const item of data) {
    const entry = object(item);
    const id = entry?.["id"];
    if (
      !entry ||
      typeof id !== "string" ||
      !/^[\x21-\x7e]{1,128}$/u.test(id) ||
      id.startsWith("openrouter/") ||
      id.endsWith(":online")
    )
      continue;
    const parameters = Array.isArray(entry["supported_parameters"])
      ? entry["supported_parameters"]
      : undefined;
    const modalities = object(entry["architecture"])?.["input_modalities"];
    const pricing = object(entry["pricing"]);
    const input = perMillion(pricing?.["prompt"]);
    const output = perMillion(pricing?.["completion"]);
    const name = entry["name"];
    models.push({
      id,
      name: typeof name === "string" && name.trim() ? name.trim().slice(0, 80) : id,
      contextWindow: finiteNumber(entry["context_length"]),
      maxOutputTokens: finiteNumber(object(entry["top_provider"])?.["max_completion_tokens"]),
      tools: parameters === undefined ? null : parameters.includes("tools"),
      vision: Array.isArray(modalities) ? modalities.includes("image") : null,
      reasoning: ["reasoning", "include_reasoning", "reasoning_effort"].some((parameter) =>
        parameters?.includes(parameter),
      )
        ? { efforts: OPENROUTER_EFFORTS, thinking: [] }
        : null,
      pricing: input === null || output === null ? null : { input, output },
      source: "provider-list",
    });
  }
  return models;
}
