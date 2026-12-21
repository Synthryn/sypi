/**
 * Hosts that speak their own wire (protobuf over Connect, a bespoke agent protocol) are served by
 * the Chat Completions dialect: the host transport turns their stream into the events below and
 * this module writes them as the SSE chunks the dialect already parses, so text, reasoning, tool
 * calls and usage reach the runtime through one validated path.
 */
export type ChatEvent =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "reasoning"; readonly text: string }
  | {
      readonly type: "tool";
      /** Position among this turn's calls; a delta repeats the index of the call it extends. */
      readonly index: number;
      readonly id?: string;
      readonly name?: string;
      readonly arguments?: string;
    }
  | { readonly type: "usage"; readonly input: number; readonly output: number }
  | { readonly type: "length" };

interface ChatSseOptions {
  readonly model: string;
  /** Delta field the reasoning is streamed in; must be one the service's descriptor lists. */
  readonly reasoningField?: string;
  /** Called once when the consumer stops reading, so the host stream can be released. */
  readonly onCancel?: () => void;
}

const ENCODER = new TextEncoder();

function chatSseResponse(events: AsyncIterable<ChatEvent>, options: ChatSseOptions): Response {
  const reasoningField = options.reasoningField ?? "reasoning_content";
  const iterator = events[Symbol.asyncIterator]();
  const toolOrder = new Map<number, number>();
  let usage: { input: number; output: number } | undefined;
  let length = false;
  let started = false;
  let finished = false;
  const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
    ENCODER.encode(
      `data: ${JSON.stringify({
        id: "chatcmpl-host",
        object: "chat.completion.chunk",
        created: 1,
        model: options.model,
        choices: [{ index: 0, delta, finish_reason: finish }],
      })}\n\n`,
    );
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (finished) return;
      if (!started) {
        started = true;
        controller.enqueue(chunk({ role: "assistant" }));
        return;
      }
      let step: IteratorResult<ChatEvent>;
      try {
        step = await iterator.next();
      } catch (error) {
        finished = true;
        controller.error(error);
        return;
      }
      if (step.done) {
        finished = true;
        controller.enqueue(
          chunk({}, length ? "length" : toolOrder.size > 0 ? "tool_calls" : "stop"),
        );
        if (usage !== undefined)
          controller.enqueue(
            ENCODER.encode(
              `data: ${JSON.stringify({
                id: "chatcmpl-host",
                object: "chat.completion.chunk",
                created: 1,
                model: options.model,
                choices: [],
                usage: {
                  prompt_tokens: usage.input,
                  completion_tokens: usage.output,
                  total_tokens: usage.input + usage.output,
                },
              })}\n\n`,
            ),
          );
        controller.enqueue(ENCODER.encode("data: [DONE]\n\n"));
        controller.close();
        return;
      }
      const event = step.value;
      if (event.type === "text") controller.enqueue(chunk({ content: event.text }));
      else if (event.type === "reasoning")
        controller.enqueue(chunk({ [reasoningField]: event.text }));
      else if (event.type === "usage" || event.type === "length") {
        if (event.type === "usage") usage = { input: event.input, output: event.output };
        else length = true;
        // Nothing was enqueued, so no further pull would come on its own.
        return this.pull?.(controller);
      } else {
        const position = toolOrder.get(event.index) ?? toolOrder.size;
        toolOrder.set(event.index, position);
        controller.enqueue(
          chunk({
            tool_calls: [
              {
                index: position,
                ...(event.id === undefined ? {} : { id: event.id, type: "function" }),
                function: {
                  ...(event.name === undefined ? {} : { name: event.name }),
                  ...(event.arguments === undefined ? {} : { arguments: event.arguments }),
                },
              },
            ],
          }),
        );
      }
    },
    async cancel() {
      finished = true;
      options.onCancel?.();
      await iterator.return?.();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

/** A JSON error body with the status a host stream rejected with, for the dialect to classify. */
export function errorResponse(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Starts the host stream and reads its first event before answering, so a rejection that arrives
 * before any output (a bad credential, a refused model) becomes the HTTP status the dialect
 * classifies, instead of a stream that dies after a 200.
 */
export async function startChatStream(
  source: AsyncIterable<ChatEvent>,
  options: ChatSseOptions,
  rejected: (error: unknown) => Response | undefined,
): Promise<Response> {
  const iterator = source[Symbol.asyncIterator]();
  let first: IteratorResult<ChatEvent>;
  try {
    first = await iterator.next();
  } catch (error) {
    const response = rejected(error);
    if (response === undefined) throw error;
    return response;
  }
  let consumed = false;
  const rest: AsyncIterable<ChatEvent> = {
    [Symbol.asyncIterator]: () => ({
      next: () => {
        if (first.done !== true && !consumed) {
          consumed = true;
          return Promise.resolve(first);
        }
        return iterator.next();
      },
      return: (value) => iterator.return?.(value) ?? Promise.resolve({ done: true, value }),
    }),
  };
  return chatSseResponse(rest, options);
}
