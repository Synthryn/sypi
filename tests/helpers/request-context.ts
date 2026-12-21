const REQUEST_CONTEXT = "[Context for this request";

/** The per-request context message rides at the end of the history; these tests compare the conversation itself. */
export function withoutRequestContext(history: unknown): unknown {
  if (!Array.isArray(history)) return history;
  const isContext = (value: unknown): boolean => {
    if (value === null || typeof value !== "object") return false;
    const text = (value as { text?: unknown }).text;
    return typeof text === "string" && text.startsWith(REQUEST_CONTEXT);
  };
  return history.flatMap((item: unknown) => {
    const turn = item as { content?: unknown; parts?: unknown };
    if (typeof turn.content === "string" && turn.content.startsWith(REQUEST_CONTEXT)) return [];
    for (const key of ["content", "parts"] as const) {
      const blocks = turn[key];
      if (!Array.isArray(blocks) || !blocks.some(isContext)) continue;
      const kept = blocks.filter((block) => !isContext(block));
      return kept.length === 0 ? [] : [{ ...turn, [key]: kept }];
    }
    return [item];
  });
}
