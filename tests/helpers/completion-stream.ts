/** The completion written as one JSON document, sent as the single chunk a router would stream it in. */
export function completionAsStream(completion: {
  readonly choices: readonly { readonly message: object; readonly [field: string]: unknown }[];
  readonly [field: string]: unknown;
}): Response {
  const chunk = {
    ...completion,
    object: "chat.completion.chunk",
    choices: completion.choices.map(({ message, ...choice }) => ({
      index: 0,
      ...choice,
      delta: {
        ...message,
        ...("tool_calls" in message && Array.isArray(message.tool_calls)
          ? {
              tool_calls: message.tool_calls.map((call: object, index) => ({ index, ...call })),
            }
          : {}),
      },
    })),
  };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}
