import { randomUUID } from "node:crypto";
import { requestNormalized } from "../providers/_dialects/normalized.ts";

/**
 * A side question is one request to the profile's selected model that reads and writes nothing of
 * the conversation: no journal record, no tools, no grants. It costs one provider request the
 * person asked for explicitly.
 */
export const SIDE_SYSTEM_PROMPT =
  "Answer the user's side question briefly and directly. You have no tools and no access to any conversation, file or earlier message.";

const DEFAULT_OUTPUT_TOKENS = 2048;

export type SideRequest = Pick<
  Parameters<typeof requestNormalized>[0],
  "provider" | "selection" | "chat" | "fetcher"
> & {
  readonly question: string;
  /** The provider's own output cap, when it has one; the answer never asks for more. */
  readonly maxOutputTokens?: number;
  readonly signal?: AbortSignal;
};

export type SideAnswer =
  | { readonly status: "answered"; readonly text: string }
  | { readonly status: "cancelled" }
  | { readonly status: "failed"; readonly reason: string };

export async function askSide(input: SideRequest): Promise<SideAnswer> {
  const { question, signal } = input;
  try {
    const completed = await requestNormalized({
      provider: input.provider,
      selection: input.selection,
      ...(input.chat === undefined ? {} : { chat: input.chat }),
      ...(input.fetcher === undefined ? {} : { fetcher: input.fetcher }),
      ...(signal === undefined ? {} : { signal }),
      request: {
        requestId: `side-${randomUUID()}`,
        modelId: input.selection.model,
        messages: [
          { kind: "system", text: SIDE_SYSTEM_PROMPT },
          { kind: "user", text: question },
        ],
        tools: [],
        options: {
          effort: null,
          maxOutputTokens: Math.min(
            input.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS,
            DEFAULT_OUTPUT_TOKENS,
          ),
        },
      },
      // The normalized body always carries an empty tool list; a side thread has no tools at all.
      prepareBody: async (body) => {
        const { tools: _tools, toolConfig: _toolConfig, ...rest } = body;
        return rest;
      },
    });
    const text = completed.output
      .flatMap((message) => (message.kind === "assistant" ? [message.text] : []))
      .join("")
      .trim();
    return text === ""
      ? { status: "failed", reason: "the model answered with nothing" }
      : { status: "answered", text };
  } catch (error) {
    if (signal?.aborted) return { status: "cancelled" };
    return { status: "failed", reason: error instanceof Error ? error.message : String(error) };
  }
}
