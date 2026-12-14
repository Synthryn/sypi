/** What a finished reply leaves to chain from: the response id, the request it answered and what it produced. */
export interface ResponsesAnchor {
  readonly id: string;
  /** The whole request as the dialect built it (stateless: it carries the full history). */
  readonly request: Readonly<Record<string, unknown>>;
  readonly output: readonly unknown[];
}

type Item = Record<string, unknown>;
const isItem = (value: unknown): value is Item =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((part) => (isItem(part) && typeof part["text"] === "string" ? part["text"] : ""))
          .join("")
      : "";

/** Whether the replayed `item` stands for the `produced` output item the server already holds. */
function replays(produced: Item, item: unknown): boolean {
  if (!isItem(item)) return false;
  if (produced["type"] === "function_call")
    return item["type"] === "function_call" && item["call_id"] === produced["call_id"];
  if (produced["type"] === "message")
    return (
      (item["type"] === undefined || item["type"] === "message") &&
      item["role"] === produced["role"] &&
      textOf(item["content"]) === textOf(produced["content"])
    );
  return item["type"] === produced["type"];
}

/**
 * The input a request adds to what `anchor` already holds on the server, or undefined when it is
 * not an append-only continuation (anything but new items after the last reply differs).
 */
export function deltaInput(
  anchor: ResponsesAnchor,
  request: Readonly<Record<string, unknown>>,
): unknown[] | undefined {
  const { input: before, ...beforeRest } = anchor.request;
  const { input, ...rest } = request;
  if (!Array.isArray(before) || !Array.isArray(input) || !same(beforeRest, rest)) return undefined;
  if (before.some((item, at) => !same(item, input[at]))) return undefined;
  let at = before.length;
  for (const produced of anchor.output) {
    if (!isItem(produced)) return undefined;
    if (replays(produced, input[at])) at++;
    // The server keeps its reasoning whether or not the history replays it.
    else if (produced["type"] !== "reasoning") return undefined;
  }
  return at < input.length ? input.slice(at) : undefined;
}

/**
 * A rejected anchor: OpenAI's WebSocket mode answers `previous_response_not_found` for an id its
 * connection does not hold (https://developers.openai.com/api/docs/guides/websocket-mode). The
 * wording test is the fallback for gateways that word it otherwise.
 */
export function staleAnchor(error: unknown): boolean {
  if (!isItem(error)) return false;
  if (error["code"] === "previous_response_not_found") return true;
  const message = error["message"];
  return (
    typeof message === "string" &&
    /previous[ _]?response/iu.test(message) &&
    /not[ _]?found|invalid|expired|stale|unsupported/iu.test(message)
  );
}
