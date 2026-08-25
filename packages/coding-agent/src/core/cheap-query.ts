import type { AssistantMessage, ModelsSimpleStreamOptions } from "@synthryn/sypi-ai";
import { Check } from "typebox/value";
import { recordCheapQueryFailure } from "./cheap-query-readers.ts";
import { sessionCost } from "./session-usage.ts";
import {
  appendSideRequest,
  createProviderCacheStateReceipt,
  createSideRequestId,
  type LiveSideRequestPrefix,
} from "./side-request.ts";
import type { CheapQueryHost, CheapQueryRequest, CheapQueryResult } from "./extensions/types.ts";

const MAX_PROMPT_CHARS = 16_000;
const MAX_SYSTEM_CHARS = 8_000;
const MAX_OUTPUT_CHARS = 4_000;
const MAX_OUTPUT_TOKENS = 512;

export interface CheapQueryHostOptions {
  readonly enabled: () => boolean;
  readonly getLivePrefix: () => LiveSideRequestPrefix | undefined;
  readonly complete: (
    prefix: LiveSideRequestPrefix,
    context: ReturnType<typeof appendSideRequest>,
    options: Pick<
      ModelsSimpleStreamOptions,
      "cacheRetention" | "maxTokens" | "sessionId" | "signal" | "transport"
    >,
  ) => Promise<AssistantMessage>;
  readonly getSignal: () => AbortSignal | undefined;
  readonly getSessionEntries: () => readonly unknown[];
  readonly isUsingOAuth: (provider: string) => boolean;
  readonly readBudgetUsd: () => number | undefined;
  readonly redact: (text: string) => string;
  readonly now?: () => number;
}

function signalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function positiveBudget(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
}

function textFrom(message: AssistantMessage): string | undefined {
  const text = message.content
    .filter(
      (content): content is { readonly type: "text"; readonly text: string } =>
        content.type === "text",
    )
    .map((content) => content.text)
    .join("\n")
    .trim();
  return text === "" ? undefined : text;
}

function validRequest(request: CheapQueryRequest): boolean {
  return (
    request.prompt.trim() !== "" &&
    request.prompt.length <= MAX_PROMPT_CHARS &&
    (request.system === undefined || request.system.length <= MAX_SYSTEM_CHARS)
  );
}

function validateAnswer(request: CheapQueryRequest, text: string): string | undefined {
  if (request.schema === undefined) return text.slice(0, MAX_OUTPUT_CHARS);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  return Check(request.schema, parsed) ? JSON.stringify(parsed) : undefined;
}

/** Build a session-owned query host. Extensions can supply content, never transport or credentials. */
export function createCheapQueryHost(options: CheapQueryHostOptions): CheapQueryHost {
  let backgroundCost = 0;
  let sideRequestSequence = 0;
  // Serializes capped requests: the budget check reads backgroundCost before the
  // provider await and the add lands after it, so overlapping requests would
  // each pass a cap that admits only one.
  let budgetTurn: Promise<unknown> = Promise.resolve();
  const clock = options.now ?? Date.now;

  const run = async (
    request: CheapQueryRequest,
    signal: AbortSignal | undefined,
  ): Promise<CheapQueryResult> => {
    if (signalAborted(signal)) return { status: "unavailable", reason: "cancelled" };

    const cap = positiveBudget(options.readBudgetUsd());
    if (cap !== undefined) {
      const spent =
        sessionCost(options.getSessionEntries(), (provider) => options.isUsingOAuth(provider)) ?? 0;
      if (spent + backgroundCost >= cap) return { status: "unavailable", reason: "budget" };
    }

    let prefix: LiveSideRequestPrefix | undefined;
    try {
      prefix = options.getLivePrefix();
      if (prefix === undefined) return { status: "unavailable", reason: "provider" };
      const context = appendSideRequest(prefix, {
        prompt: request.prompt,
        system: request.system,
        timestamp: clock(),
      });
      const sideRequestId = createSideRequestId(prefix.identity, ++sideRequestSequence);
      const message = await options.complete(prefix, context, {
        cacheRetention: prefix.cacheRetention,
        maxTokens: MAX_OUTPUT_TOKENS,
        sessionId: prefix.providerCacheKey,
        ...(signal === undefined ? {} : { signal }),
        ...(prefix.transport === undefined ? {} : { transport: prefix.transport }),
      });
      if (message.stopReason === "aborted" || signalAborted(signal)) {
        return { status: "unavailable", reason: "cancelled" };
      }
      if (message.stopReason === "error") {
        recordCheapQueryFailure(message.provider, "error", clock());
        return { status: "unavailable", reason: "failed" };
      }
      if (!options.isUsingOAuth(message.provider)) backgroundCost += message.usage.cost.total;
      const text = textFrom(message);
      if (text === undefined) {
        recordCheapQueryFailure(message.provider, "parse", clock());
        return { status: "unavailable", reason: "failed" };
      }
      const valid = validateAnswer(request, text);
      if (valid === undefined) {
        recordCheapQueryFailure(message.provider, "parse", clock());
        return { status: "unavailable", reason: "failed" };
      }
      return {
        status: "ok",
        text: options.redact(valid),
        receipt: createProviderCacheStateReceipt(prefix.identity, sideRequestId, message.usage),
      };
    } catch {
      if (signalAborted(signal)) return { status: "unavailable", reason: "cancelled" };
      recordCheapQueryFailure(prefix?.model.provider ?? "unknown", "error", clock());
      return { status: "unavailable", reason: "failed" };
    }
  };

  return async (request): Promise<CheapQueryResult> => {
    if (!options.enabled()) return { status: "unavailable", reason: "disabled" };
    if (!validRequest(request)) return { status: "unavailable", reason: "failed" };
    const signal = options.getSignal();
    if (signalAborted(signal)) return { status: "unavailable", reason: "cancelled" };
    if (positiveBudget(options.readBudgetUsd()) === undefined) return run(request, signal);
    const result = budgetTurn.then(() => run(request, signal));
    budgetTurn = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}
