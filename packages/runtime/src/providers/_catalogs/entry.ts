import { finiteNumber } from "../_shared/limit-windows.ts";
import { object } from "../_shared/wire-values.ts";

/** What one catalog says about one model; an absent field means the catalog did not say. */
interface CatalogReasoning {
  efforts: string[];
  thinking: ("on" | "off")[];
  budgetMin?: number;
  /** Only a provider listing knows its own budget ceiling; catalogs leave it to the output limit. */
  budgetMax?: number;
}
export interface CatalogModel {
  name?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  tools?: boolean;
  vision?: boolean;
  /** `null` = the catalog says the model has no reasoning controls, which ends the cascade. */
  reasoning?: CatalogReasoning | null;
  /** OpenRouter's `supported_parameters` named reasoning without a record; see `mergeFacts`. */
  reasoningParameter?: "levels" | "toggle";
  pricing?: { input: number; output: number; cacheRead?: number };
  releaseDate?: string;
  deprecated?: true;
}
export type CatalogBucket = Record<string, CatalogModel>;
/** Provider key (OpenRouter: vendor prefix) → model id → facts. */
export type CatalogData = Record<string, CatalogBucket>;

const MAX_MODELS_PER_PROVIDER = 5000;
const MAX_TOKENS = 10_000_000;
const MAX_EFFORTS = 16;
const ID = /^[\x21-\x7e]{1,160}$/u;
const EFFORT = /^[a-z]{1,16}$/u;
const DATE = /^(\d{4}-\d{2})(-\d{2})?$/u;

/** Untrusted ids become object keys, so the maps have no prototype to poison. */
export const dict = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;
export const validId = (value: unknown): value is string =>
  typeof value === "string" && ID.test(value);

const tokens = (value: unknown): number | undefined => {
  const n = finiteNumber(value);
  return n !== null && Number.isInteger(n) && n > 0 && n <= MAX_TOKENS ? n : undefined;
};
const price = (value: unknown): number | undefined => {
  const n = finiteNumber(value);
  return n !== null && n >= 0 && n <= 1_000_000 ? n : undefined;
};

function cleanReasoning(raw: unknown): CatalogReasoning | undefined {
  const r = object(raw);
  if (r === undefined) return undefined;
  const efforts = Array.isArray(r["efforts"])
    ? [
        ...new Set(
          r["efforts"].filter((e): e is string => typeof e === "string" && EFFORT.test(e)),
        ),
      ].slice(0, MAX_EFFORTS)
    : [];
  const thinking = Array.isArray(r["thinking"])
    ? (["on", "off"] as const).filter((t) => (r["thinking"] as unknown[]).includes(t))
    : [];
  const budgetMin = tokens(r["budgetMin"]);
  const budgetMax = tokens(r["budgetMax"]);
  return {
    efforts,
    thinking,
    ...(budgetMin === undefined ? {} : { budgetMin }),
    ...(budgetMax === undefined ? {} : { budgetMax }),
  };
}

function tokenPrices(raw: Record<string, unknown> | undefined) {
  const input = price(raw?.["input"]);
  const output = price(raw?.["output"]);
  if (input === undefined || output === undefined) return undefined;
  const optional: { cacheRead?: number; cacheWrite?: number; cacheWrite1h?: number } = {};
  for (const key of ["cacheRead", "cacheWrite", "cacheWrite1h"] as const) {
    const value = price(raw?.[key]);
    if (value !== undefined) optional[key] = value;
  }
  return { input, output, ...optional };
}

/**
 * The one place a catalog entry (fresh from a parser or read back from the cache) is held to the
 * limits; a field that fails is dropped, the entry stays.
 */
export function cleanModel(raw: Record<string, unknown>): CatalogModel {
  const name = typeof raw["name"] === "string" ? raw["name"].trim() : "";
  const pricing = object(raw["pricing"]);
  const prices = tokenPrices(pricing);
  const above = object(pricing?.["above"]);
  const step = tokens(above?.["tokens"]);
  const stepPrices = tokenPrices(above);
  const date = typeof raw["releaseDate"] === "string" ? DATE.exec(raw["releaseDate"]) : null;
  const releaseDate = date === null ? undefined : `${date[1]}${date[2] ?? "-01"}`;
  const contextWindow = tokens(raw["contextWindow"]);
  const maxOutputTokens = tokens(raw["maxOutputTokens"]);
  const reasoning = raw["reasoning"] === null ? null : cleanReasoning(raw["reasoning"]);
  return {
    ...(name.length > 0 && name.length <= 80 ? { name } : {}),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    ...(typeof raw["tools"] === "boolean" ? { tools: raw["tools"] } : {}),
    ...(typeof raw["vision"] === "boolean" ? { vision: raw["vision"] } : {}),
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(raw["reasoningParameter"] === "levels" || raw["reasoningParameter"] === "toggle"
      ? { reasoningParameter: raw["reasoningParameter"] }
      : {}),
    ...(prices === undefined
      ? {}
      : {
          pricing: {
            ...prices,
            ...(step === undefined || stepPrices === undefined
              ? {}
              : { above: { ...stepPrices, tokens: step } }),
          },
        }),
    ...(releaseDate === undefined || !Number.isFinite(Date.parse(releaseDate))
      ? {}
      : { releaseDate }),
    ...(raw["deprecated"] === true ? { deprecated: true as const } : {}),
  };
}

/** Cleans every model of one provider; a bad id or entry is skipped, and a provider with none is absent. */
export function cleanBucket(
  entries: Iterable<readonly [string, unknown]>,
  fields: (raw: Record<string, unknown>) => Record<string, unknown>,
): CatalogBucket | undefined {
  const bucket = dict<CatalogModel>();
  let count = 0;
  for (const [id, value] of entries) {
    const raw = object(value);
    if (raw === undefined || !validId(id)) continue;
    bucket[id] = cleanModel(fields(raw));
    if (++count >= MAX_MODELS_PER_PROVIDER) break;
  }
  return count === 0 ? undefined : bucket;
}
