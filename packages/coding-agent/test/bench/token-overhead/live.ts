/**
 * Token-overhead benchmark: live DeepSeek validation client.
 *
 * Sends the assembled prompt once (cold) and twice (warm cache) through
 * api.deepseek.com and reads the real usage numbers the API returns. The API
 * key is resolved from the environment or the local opencode credential file
 * and is never printed, logged, or written to disk by this harness.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

/**
 * deepseek-v4-flash prices, USD per 1M tokens, from the product catalog
 * (packages/ai/src/providers/data/deepseek.json). cacheRead is the automatic
 * prefix-cache hit price DeepSeek charges for a cached prompt prefix.
 */
export const FLASH_PRICES = {
  input: 0.14,
  output: 0.28,
  cacheRead: 0.0028,
} as const;

export interface Usage {
  readonly promptTokens: number;
  readonly cachedTokens: number;
  readonly outputTokens: number;
}

export interface ChatResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly usedStrictFallback: boolean;
  readonly usage?: Usage;
}

export interface LiveCallRecord {
  readonly label: string;
  readonly round: number;
  readonly ok: boolean;
  readonly error?: string;
  readonly usedStrictFallback: boolean;
  readonly usage?: Usage;
  readonly costUsd: number;
}

/** Cost of one usage record at the flash rate card. */
export function usageCostUsd(usage: Usage): number {
  const missed = Math.max(0, usage.promptTokens - usage.cachedTokens);
  return (
    (missed * FLASH_PRICES.input +
      usage.cachedTokens * FLASH_PRICES.cacheRead +
      usage.outputTokens * FLASH_PRICES.output) /
    1_000_000
  );
}

function readOpendCodeKey(): string | undefined {
  const candidates = [
    join(homedir(), ".local", "share", "opencode", "auth.json"),
    join(homedir(), ".config", "opencode", "auth.json"),
  ];
  for (const file of candidates) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, "utf-8"));
      if (typeof parsed !== "object" || parsed === null) continue;
      const root = parsed as Readonly<Record<string, unknown>>;
      const deepseek = root["deepseek"];
      if (typeof deepseek === "object" && deepseek !== null) {
        const key = (deepseek as Readonly<Record<string, unknown>>)["key"];
        if (typeof key === "string" && key !== "") return key;
      }
    } catch {
      // Unreadable credential file: fall through to the next source.
    }
  }
  return undefined;
}

/** Resolve the DeepSeek API key without exposing it. */
export function resolveDeepseekKey(): string | undefined {
  const env = process.env["DEEPSEEK_API_KEY"];
  if (env !== undefined && env !== "") return env;
  return readOpendCodeKey();
}

export interface LiveOptions {
  readonly apiKey: string;
  readonly model: string;
  readonly system: string;
  readonly wireTools: ReadonlyArray<{
    readonly type: "function";
    readonly function: {
      readonly name: string;
      readonly description: string;
      readonly parameters: Readonly<Record<string, unknown>>;
      readonly strict: boolean;
    };
  }>;
  readonly task: string;
  readonly maxTokens: number;
}

async function postChat(options: LiveOptions, allowStrict: boolean): Promise<ChatResult> {
  const body = {
    model: options.model,
    messages: [
      { role: "system", content: options.system },
      { role: "user", content: options.task },
    ],
    ...(options.wireTools.length === 0
      ? {}
      : {
          tools: allowStrict
            ? options.wireTools
            : options.wireTools.map((tool) => ({
                ...tool,
                function: { ...tool.function, strict: false },
              })),
        }),
    max_tokens: options.maxTokens,
    stream: false,
  };

  let response: Response;
  try {
    response = await fetch("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${options.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `network: ${message}`, usedStrictFallback: false };
  }

  const text = await response.text();
  if (!response.ok) {
    const mentionsStrict = /strict/i.test(text);
    return {
      ok: false,
      error: `http ${response.status}: ${text.slice(0, 300)}`,
      usedStrictFallback: false,
      ...(mentionsStrict && allowStrict ? { usedStrictFallback: true } : {}),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "non-json response body", usedStrictFallback: false };
  }
  if (typeof parsed !== "object" || parsed === null) {
    return { ok: false, error: "unexpected response shape", usedStrictFallback: false };
  }
  const usage = (parsed as Readonly<Record<string, unknown>>)["usage"];
  if (typeof usage !== "object" || usage === null) {
    return { ok: false, error: "response missing usage", usedStrictFallback: false };
  }
  const usageRecord = usage as Readonly<Record<string, unknown>>;
  const promptTokens = usageRecord["prompt_tokens"];
  const outputTokens = usageRecord["completion_tokens"];
  if (typeof promptTokens !== "number" || typeof outputTokens !== "number") {
    return { ok: false, error: "usage missing token counts", usedStrictFallback: false };
  }
  const details =
    typeof usageRecord["prompt_tokens_details"] === "object" &&
    usageRecord["prompt_tokens_details"] !== null
      ? (usageRecord["prompt_tokens_details"] as Readonly<Record<string, unknown>>)
      : undefined;
  const cachedTokens =
    typeof details?.["cached_tokens"] === "number"
      ? details["cached_tokens"]
      : typeof usageRecord["prompt_cache_hit_tokens"] === "number"
        ? usageRecord["prompt_cache_hit_tokens"]
        : 0;

  return {
    ok: true,
    usedStrictFallback: false,
    usage: {
      promptTokens,
      cachedTokens: cachedTokens as number,
      outputTokens,
    },
  };
}

/**
 * Run one label twice (cold then warm) and return both records plus the warm
 * cache read fraction. Round 1 is cache-busted (a random marker appended to
 * the system message) so a warm server-side prefix cache from an earlier run
 * cannot mask the cold price; round 2 is the exact product payload, which
 * lands fully in the cache. Retries once without `strict` when the API
 * rejects it.
 */
export async function runLivePair(options: {
  readonly label: string;
  readonly apiKey: string;
  readonly model: string;
  readonly system: string;
  readonly wireTools: LiveOptions["wireTools"];
  readonly task: string;
}): Promise<{ readonly records: readonly LiveCallRecord[]; readonly cacheHitFraction: number }> {
  const nonce = randomUUID();
  const records: LiveCallRecord[] = [];
  for (const round of [1, 2]) {
    const system =
      round === 1 ? `${options.system}\n\n<!-- benchmark cache-bust: ${nonce} -->` : options.system;
    const first = await postChat({ ...options, system, maxTokens: 16 }, true);
    if (!first.ok && first.usedStrictFallback) {
      const retried = await postChat({ ...options, maxTokens: 16 }, false);
      records.push({
        label: options.label,
        round,
        ok: retried.ok,
        ...(retried.error === undefined ? {} : { error: retried.error }),
        usedStrictFallback: true,
        ...(retried.usage === undefined ? {} : { usage: retried.usage }),
        costUsd: retried.usage === undefined ? 0 : usageCostUsd(retried.usage),
      });
      continue;
    }
    records.push({
      label: options.label,
      round,
      ok: first.ok,
      ...(first.error === undefined ? {} : { error: first.error }),
      usedStrictFallback: first.usedStrictFallback,
      ...(first.usage === undefined ? {} : { usage: first.usage }),
      costUsd: first.usage === undefined ? 0 : usageCostUsd(first.usage),
    });
    if (!first.ok) break;
  }
  const warm = records.find((record) => record.round === 2 && record.ok);
  const cacheHitFraction =
    warm?.usage === undefined || warm.usage.promptTokens === 0
      ? 0
      : warm.usage.cachedTokens / warm.usage.promptTokens;
  return { records, cacheHitFraction };
}

/** Hard spend ceiling, driven by real usage numbers from the API. */
export class BudgetTracker {
  private spentUsd = 0;
  readonly limitUsd: number;

  constructor(limitUsd: number) {
    this.limitUsd = limitUsd;
  }

  get spent(): number {
    return this.spentUsd;
  }

  /** Record spend; returns false once the ceiling is exceeded. */
  spend(costUsd: number): boolean {
    this.spentUsd += costUsd;
    return this.spentUsd <= this.limitUsd;
  }
}
