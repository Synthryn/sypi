import { createHash } from "node:crypto";
import type {
  ChatJudgeBackend,
  ChatReviewerSelection,
  CommandReviewBindings,
  CommandReviewInput,
  CommandReviewResult,
  CommandReviewerSelection,
} from "./command-review.ts";
import {
  CommandReviewFailure,
  boundedText,
  checkedCriteria,
  containsControl,
  hasExactKeys,
  isPlainRecord,
  maximumRiskAllows,
  text,
} from "./command-review-input.ts";
import { GEMINI_COMMAND_REVIEW_SCHEMA, risk } from "./command-review-schema.ts";
import type { MessagesResult } from "../providers/_dialects/messages.ts";
import type { ResponsesResult } from "../providers/_dialects/responses.ts";
import type { GenerateContentResult } from "../providers/_dialects/generate-content.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

const MAX_CHAT_RESPONSE_BYTES = 12 * 1024;
interface ChatReviewerCredential {
  readonly accountId: string;
  readonly apiKey: string;
}

/** Resolves only the separately selected reviewer credential, never the coding selection. */
export function createSupportedChatJudgeBackend(input: {
  readonly resolveCredential: (
    selection: ChatReviewerSelection,
  ) => Promise<ChatReviewerCredential | undefined>;
  readonly fetcher?: typeof fetch;
}): ChatJudgeBackend {
  const fetcher = input.fetcher ?? fetch;
  return async (selectionValue, request) => {
    const selection = checkedSelection(selectionValue);
    if (request.signal.aborted) throw new CommandReviewFailure("aborted");
    const credential = await input.resolveCredential(selection);
    if (
      !credential ||
      typeof credential.accountId !== "string" ||
      credential.accountId.length === 0 ||
      typeof credential.apiKey !== "string" ||
      credential.apiKey.length === 0
    ) {
      throw new CommandReviewFailure("unsupported");
    }
    if (
      request.state.includes(credential.apiKey) ||
      request.systemPolicy.includes(credential.apiKey)
    ) {
      throw new CommandReviewFailure("incomplete-context");
    }
    const selected = {
      accountId: credential.accountId,
      apiKey: credential.apiKey,
      model: selection.modelReference,
    };
    if (selected.model.includes(credential.apiKey)) {
      throw new CommandReviewFailure("incomplete-context");
    }
    const attempt = await request.accounting?.begin(selection);
    const completed = async <
      Result extends MessagesResult | ResponsesResult | GenerateContentResult,
    >(
      result: Result,
    ): Promise<Result> => {
      await attempt?.completed(result);
      if (result.status !== "completed") throw new CommandReviewFailure("transport");
      return result;
    };
    if (selection.providerReference === "anthropic-messages") {
      const { requestMessages } = await import("../providers/_dialects/messages.ts");
      const result = await completed(
        await requestMessages(
          {
            selection: selected,
            body: {
              max_tokens: 1024,
              system: request.systemPolicy,
              messages: [{ role: "user", content: request.state }],
              output_config: {
                format: { type: "json_schema", schema: request.outputSchema },
              },
            },
            signal: request.signal,
          },
          fetcher,
        ),
      );
      return result.text;
    }
    if (selection.providerReference === "openai-responses") {
      const { requestResponses } = await import("../providers/_dialects/responses.ts");
      const result = await completed(
        await requestResponses(
          {
            selection: selected,
            body: {
              instructions: request.systemPolicy,
              input: request.state,
              max_output_tokens: 1024,
              text: {
                format: {
                  type: "json_schema",
                  name: "sypi_command_review",
                  strict: true,
                  schema: request.outputSchema,
                },
              },
            },
            signal: request.signal,
          },
          fetcher,
        ),
      );
      return result.text;
    }
    if (selection.providerReference === "google-generate-content") {
      const { requestGenerateContent } = await import("../providers/_dialects/generate-content.ts");
      const result = await completed(
        await requestGenerateContent(
          {
            selection: selected,
            body: {
              systemInstruction: { parts: [{ text: request.systemPolicy }] },
              contents: [{ role: "user", parts: [{ text: request.state }] }],
              generationConfig: {
                responseMimeType: "application/json",
                responseSchema: GEMINI_COMMAND_REVIEW_SCHEMA,
                maxOutputTokens: 1024,
              },
            },
            signal: request.signal,
          },
          fetcher,
        ),
      );
      return result.candidates.map((candidate) => candidate.text).join("");
    }
    throw new CommandReviewFailure("unsupported");
  };
}

function expectedBindings(value: unknown, expected: CommandReviewBindings): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["action", "context", "policy", "decision"]) &&
    value["action"] === expected.action &&
    value["context"] === expected.context &&
    value["policy"] === expected.policy &&
    value["decision"] === expected.decision
  );
}

function providerText(value: unknown): string {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > MAX_CHAT_RESPONSE_BYTES) {
    throw new CommandReviewFailure("malformed");
  }
  return value;
}

export function checkedChatResult(
  raw: unknown,
  input: Omit<CommandReviewInput, "selection"> & { readonly selection: ChatReviewerSelection },
): CommandReviewResult {
  const source = providerText(raw);
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    throw new CommandReviewFailure("malformed");
  }
  if (
    !isRecord(parsed) ||
    !hasExactKeys(parsed, ["bindings", "risk", "authorization", "decision", "rationale"]) ||
    !expectedBindings(parsed["bindings"], input.bindings) ||
    !risk(parsed["risk"]) ||
    (parsed["authorization"] !== "within-scope" &&
      parsed["authorization"] !== "outside-scope" &&
      parsed["authorization"] !== "uncertain") ||
    (parsed["decision"] !== "allow" &&
      parsed["decision"] !== "deny" &&
      parsed["decision"] !== "uncertain") ||
    typeof parsed["rationale"] !== "string"
  ) {
    throw new CommandReviewFailure("malformed");
  }
  if (parsed["authorization"] === "uncertain" || parsed["decision"] === "uncertain") {
    throw new CommandReviewFailure("uncertain");
  }
  const criteria = checkedCriteria(input.criteria);
  const allowed =
    parsed["authorization"] === "within-scope" &&
    maximumRiskAllows(parsed["risk"], criteria.maximumRisk);
  if (parsed["decision"] === "allow" && !allowed) {
    throw new CommandReviewFailure("malformed");
  }
  const rationale = boundedText(parsed["rationale"], "review rationale", 2 * 1024).value;
  if (rationale.trim().length === 0) throw new CommandReviewFailure("malformed");
  return Object.freeze({
    status: "reviewed",
    decision: parsed["decision"],
    risk: parsed["risk"],
    authorization: parsed["authorization"],
    rationale,
    rationaleSource: "reviewer",
    backend: input.selection.backend,
    providerReference: input.selection.providerReference,
    modelReference: input.selection.modelReference,
    evidence: Object.freeze({ format: "strict-json-v1" }),
    bindings: input.bindings,
  });
}

export function checkedSelection(selection: unknown): CommandReviewerSelection {
  if (
    !isPlainRecord(selection) ||
    selection["backend"] !== "chat-judge" ||
    !hasExactKeys(selection, [
      "backend",
      "providerReference",
      "credentialReference",
      "modelReference",
    ])
  ) {
    throw new CommandReviewFailure("unsupported");
  }
  const providerReference = text(
    selection["providerReference"],
    "reviewer provider reference",
    256,
  );
  const credentialReference = text(
    selection["credentialReference"],
    "reviewer credential reference",
    256,
  );
  const modelReference = text(selection["modelReference"], "reviewer model reference", 256);
  if (
    providerReference.length === 0 ||
    providerReference.trim() !== providerReference ||
    credentialReference.length === 0 ||
    credentialReference.trim() !== credentialReference ||
    modelReference.length === 0 ||
    modelReference.trim() !== modelReference ||
    (providerReference !== "anthropic-messages" &&
      providerReference !== "google-generate-content" &&
      providerReference !== "openai-responses") ||
    [providerReference, credentialReference, modelReference].some(containsControl)
  ) {
    throw new CommandReviewFailure("unsupported");
  }
  return Object.freeze({
    backend: "chat-judge",
    providerReference,
    credentialReference,
    modelReference,
  });
}

export function checkedBindings(bindings: CommandReviewBindings): CommandReviewBindings {
  if (
    !isRecord(bindings) ||
    !hasExactKeys(bindings, ["action", "context", "policy", "decision"]) ||
    ![bindings.action, bindings.context, bindings.policy, bindings.decision].every(
      (item) => typeof item === "string" && /^[0-9a-f]{64}$/u.test(item),
    )
  ) {
    throw new CommandReviewFailure("malformed");
  }
  return Object.freeze({ ...bindings });
}

export function digestReviewPart(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value) ?? "undefined")
    .digest("hex");
}
