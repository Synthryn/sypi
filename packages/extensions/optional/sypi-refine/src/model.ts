import { stripVTControlCharacters } from "node:util";
import {
  completeSimple,
  estimateTokens,
  type Api,
  type AssistantMessage,
  type Context,
  type Model,
  type SimpleStreamOptions,
  type Usage,
} from "@synthryn/sypi-ai/compat";

export const REFINE_SYSTEM_PROMPT =
  "Rewrite the draft into a ready-to-send prompt for a coding agent. Preserve its intent, language, concrete names, paths, numbers, quotes, errors, constraints, and acceptance criteria. Use standard technical terms only when confident. Do not invent scope, stack, features, or requirements. Do not answer the draft. Return only the rewritten prompt.";

export const MAX_DRAFT_CHARACTERS = 24_000;
const MIN_OUTPUT_TOKENS = 192;
const MAX_OUTPUT_TOKENS = 1_024;

export interface RefineRequestAuth {
  readonly apiKey?: string;
  readonly headers?: Record<string, string>;
  readonly env?: Record<string, string>;
}

export interface RefineSuccess {
  readonly status: "ok";
  readonly rewrite: string;
  readonly usage: Usage;
}

export type RefineCallResult =
  | RefineSuccess
  | { readonly status: "cancelled" }
  | { readonly status: "error"; readonly message: string };

export type CompleteRefine = (
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
) => Promise<AssistantMessage>;

export interface RefineModelDependencies {
  readonly complete?: CompleteRefine;
  readonly now?: () => number;
}

export function outputTokenLimit(draft: string, modelMaximum = MAX_OUTPUT_TOKENS): number {
  const proportional = Math.ceil(estimateTokens(draft) * 1.15) + 64;
  return Math.max(
    1,
    Math.min(modelMaximum, MAX_OUTPUT_TOKENS, Math.max(MIN_OUTPUT_TOKENS, proportional)),
  );
}

function assistantText(message: AssistantMessage): string {
  return message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("")
    .trim();
}

/** Strip terminal controls and bidi overrides before model text reaches TUI or editor output. */
export function sanitizePromptText(value: string): string {
  let clean = "";
  for (const character of stripVTControlCharacters(value)) {
    const code = character.codePointAt(0);
    if (code === undefined) continue;
    const terminalControl =
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      (code >= 0x7f && code <= 0x9f);
    const bidiOverride =
      code === 0x061c ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069);
    if (!terminalControl && !bidiOverride) clean += character;
  }
  return clean;
}

/** Remove only a model-added outer Markdown fence, never fences inside the prompt. */
export function normalizeRewrite(value: string): string {
  const trimmed = sanitizePromptText(value).trim();
  const match = /^```(?:text|markdown|md)?[\t ]*\r?\n([\s\S]*?)\r?\n```$/iu.exec(trimmed);
  return (match?.[1] ?? trimmed).trim();
}

export async function callRefineModel(
  draft: string,
  model: Model<Api>,
  auth: RefineRequestAuth,
  signal: AbortSignal,
  dependencies: RefineModelDependencies = {},
): Promise<RefineCallResult> {
  const complete = dependencies.complete ?? completeSimple;
  const now = dependencies.now ?? Date.now;
  const maxTokens = outputTokenLimit(draft, model.maxTokens);
  const estimatedInput = estimateTokens(REFINE_SYSTEM_PROMPT) + estimateTokens(draft) + 8;
  if (model.contextWindow > 0 && estimatedInput + maxTokens > model.contextWindow) {
    return {
      status: "error",
      message: `draft exceeds the ${model.name} context window; shorten it or choose another model`,
    };
  }
  const options: SimpleStreamOptions = {
    cacheRetention: "none",
    maxRetries: 0,
    maxRetryDelayMs: 5_000,
    maxTokens,
    signal,
    timeoutMs: 45_000,
    ...(model.reasoning ? { reasoning: "minimal" as const } : { temperature: 0 }),
    ...(auth.apiKey === undefined ? {} : { apiKey: auth.apiKey }),
    ...(auth.headers === undefined ? {} : { headers: auth.headers }),
    ...(auth.env === undefined ? {} : { env: auth.env }),
  };

  try {
    const response = await complete(
      model,
      {
        systemPrompt: REFINE_SYSTEM_PROMPT,
        messages: [{ role: "user", content: draft, timestamp: now() }],
      },
      options,
    );
    if (signal.aborted || response.stopReason === "aborted") return { status: "cancelled" };
    if (response.stopReason === "error") {
      return { status: "error", message: response.errorMessage ?? "model request failed" };
    }
    if (response.stopReason !== "stop") {
      return {
        status: "error",
        message:
          response.stopReason === "length"
            ? "rewrite reached the output limit; shorten the draft or choose another model"
            : `rewrite stopped with ${response.stopReason}`,
      };
    }
    const rewrite = normalizeRewrite(assistantText(response));
    return rewrite === ""
      ? { status: "error", message: "model returned an empty rewrite" }
      : { status: "ok", rewrite, usage: response.usage };
  } catch (error: unknown) {
    if (signal.aborted) return { status: "cancelled" };
    return { status: "error", message: error instanceof Error ? error.message : String(error) };
  }
}

const ANCHOR_PATTERNS = [
  /`[^`\r\n]+`/gu,
  /"[^"\r\n]+"/gu,
  /(?:^|[\s([{])('[^'\r\n]+')(?=$|[\s)\]},.;:!?])/gmu,
  /https?:\/\/[^\s<>]+/gu,
  /(?:^|\s)((?:\.{0,2}\/|~\/)[^\s,;]+)/gmu,
  /\b[A-Za-z]:\\[^\s,;]+/gu,
  /--[A-Za-z0-9][\w-]*/gu,
  /\b\d+(?:\.\d+)*\b/gu,
] as const;

/** High-confidence exact values whose loss should be visible before acceptance. */
export function extractAnchors(draft: string): string[] {
  const anchors = new Set<string>();
  for (const pattern of ANCHOR_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of draft.matchAll(pattern)) {
      const value = (match[1] ?? match[0]).trim();
      if (value !== "") anchors.add(value);
    }
  }
  return [...anchors];
}

export function missingAnchors(draft: string, rewrite: string): string[] {
  return extractAnchors(draft).filter((anchor) => !rewrite.includes(anchor));
}

export function usageSummary(usage: Usage, includeCost = true): string {
  const cost =
    includeCost && usage.cost.total > 0
      ? ` · $${usage.cost.total.toFixed(usage.cost.total < 0.0001 ? 6 : 4)}`
      : "";
  const cache = usage.cacheRead > 0 ? ` · ${usage.cacheRead} cached` : "";
  return `${usage.input} in · ${usage.output} out${cache}${cost}`;
}
