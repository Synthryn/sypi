/**
 * OpenAI's hosted web search on its own Responses service: which models have it, whether the
 * person's prompt asks for another search tool, and the request edit that swaps SyPi's search tool
 * for it.
 */

/**
 * Models documented to take the hosted `web_search` tool. shortcut: the provider's model listing
 * carries no such flag, so extend this as OpenAI documents more models.
 */
const HOSTED_SEARCH_MODEL = /^(?:gpt-5|gpt-4o|gpt-4\.1(?!-nano)|o3|o4-mini)/u;
export const hostedWebSearch = (model: string): boolean => HOSTED_SEARCH_MODEL.test(model);

/** The engines of the Web search extension, which a prompt may name without the tool's own name. */
const ENGINES = [
  "searxng",
  "tavily",
  "exa",
  "brave",
  "kagi",
  "duckduckgo",
  "jina",
  "perplexity",
  "firecrawl",
  "parallel",
  "hackernews",
  "startpage",
  "ecosia",
];
/** The extension's search tool as the model sees it: `<package>__web_search`, maybe with a collision suffix. */
const OWN_SEARCH_TOOL = /__web_search(?:_[0-9a-z]+)?$/u;

const normal = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_|_$/gu, "");

const SEARCH_WITH =
  /\bsearch(?:ing)?\b[^\n]{0,160}?\b(?:using|with|via)\s+(?:the\s+|my\s+)?([\w.-]+)/giu;
const USE_TO_SEARCH = /\buse\s+(?:the\s+)?([\w.-]+)\s+to\s+search\b/giu;

/**
 * Whether the prompt asks for a search through a named tool: `search ... using|with|via <name>` or
 * `use <name> to search`, where the name is an engine or one of the tools offered. Conservative:
 * any other wording keeps the hosted search.
 */
export function promptNamesTool(prompt: string, toolNames: readonly string[]): boolean {
  const known = new Set(ENGINES);
  for (const name of toolNames)
    for (const part of [name, ...name.split("__")]) known.add(normal(part));
  known.delete("");
  return [...prompt.matchAll(SEARCH_WITH), ...prompt.matchAll(USE_TO_SEARCH)].some(([, name]) =>
    known.has(normal(name ?? "")),
  );
}

type Item = Record<string, unknown>;

function latestUserText(input: unknown): string {
  if (!Array.isArray(input)) return "";
  const user = (input as Item[]).findLast((item) => item["role"] === "user");
  const content = user?.["content"];
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as Item[])
    .flatMap((part) => (typeof part["text"] === "string" ? [part["text"]] : []))
    .join("\n");
}

/**
 * Lays the hosted search over a Responses body and takes the extension's search tool out of it,
 * unless the latest user prompt names a tool, or the model already carries the hosted one.
 */
export function useHostedSearch(body: Record<string, unknown>): void {
  const tools = Array.isArray(body["tools"]) ? (body["tools"] as Item[]) : [];
  const names = tools.flatMap((tool) => (typeof tool["name"] === "string" ? [tool["name"]] : []));
  if (promptNamesTool(latestUserText(body["input"]), names)) return;
  body["tools"] = [
    ...tools.filter(
      (tool) => !(typeof tool["name"] === "string" && OWN_SEARCH_TOOL.test(tool["name"])),
    ),
    ...(tools.some((tool) => tool["type"] === "web_search") ? [] : [{ type: "web_search" }]),
  ];
}
