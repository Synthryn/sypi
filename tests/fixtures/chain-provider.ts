import { call, message, reply, scriptedProvider } from "./private-provider.ts";

interface InputItem {
  readonly type?: string;
  readonly role?: string;
  readonly content?: readonly { readonly text?: string }[] | string;
}

const textOf = (item: InputItem): string =>
  typeof item.content === "string"
    ? item.content
    : (item.content?.map((part) => part.text ?? "").join("\n") ?? "");

/**
 * Explicit contributor-only model fixture for long tool chains. A message `chain 10` makes the
 * model search the workspace ten times, one tool call per request, then report; any later message
 * (such as "continue") carries on from the steps the history already holds. It never uses the network.
 */
export function createChainProviderFixture(options: { readonly stepMs?: number } = {}) {
  return scriptedProvider(async (text) => {
    const body = JSON.parse(text) as { readonly input?: readonly InputItem[] };
    const items = body.input ?? [];
    const id = `fixture-chain-${text.length}-${Date.now()}`;
    const asked = items.findLastIndex(
      (item) => item.role === "user" && /\bchain\s+\d+/u.test(textOf(item)),
    );
    const total = Number(/\bchain\s+(\d+)/u.exec(textOf(items[asked] ?? {}))?.[1] ?? 0);
    if (total === 0) return reply(id, [message(`${id}-help`, "Say `chain <steps>`.")]);
    const done = items.slice(asked).filter((item) => item.type === "function_call_output").length;
    if (options.stepMs !== undefined) await new Promise((r) => setTimeout(r, options.stepMs));
    if (done >= total)
      return reply(id, [message(`${id}-done`, `Chain finished after ${total} steps.`)]);
    const step = done + 1;
    return reply(id, [
      message(`${id}-lead`, `Step ${step} of ${total}. `),
      call(
        `${id}-call`,
        `${id}-step-${step}`,
        "workspace_search",
        JSON.stringify({
          query: `step-${step}`,
          excludes: [],
          maxFiles: 10,
          maxBytes: 65536,
          maxResults: 5,
        }),
      ),
    ]);
  });
}
