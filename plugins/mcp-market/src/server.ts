import type { Category } from "./config.ts";

/** A variable or header the server needs; the person enters its value in the host's MCP settings. */
export interface Need {
  readonly kind: "env" | "header";
  readonly name: string;
  readonly secret: boolean;
  readonly required: boolean;
}

/** What one install would put in the config file; nothing here is ever run by this plugin. */
export type Launch =
  | { readonly kind: "stdio"; readonly command: string; readonly args: readonly string[] }
  | { readonly kind: "http"; readonly url: string };

export interface Server {
  /** The registry name, e.g. `io.github.owner/name`. */
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly publisher: string;
  readonly category: Category;
  readonly source: "registry" | "curated";
  /** Curated by SyPi, or listed by a registry with a repository and an active status. */
  readonly verified: boolean;
  readonly repository: string;
  readonly installs: number | undefined;
  readonly needs: readonly Need[];
  /** Absent when the listing cannot be turned into a launch; `blocked` says why. */
  readonly launch: Launch | undefined;
  readonly blocked: string;
}

export const transportOf = (server: Server): "stdio" | "http" => server.launch?.kind ?? "stdio";

const curated = (
  name: string,
  title: string,
  description: string,
  publisher: string,
  category: Category,
  repository: string,
  launch: Launch,
  needs: readonly Need[] = [],
): Server => ({
  name,
  title,
  description,
  publisher,
  category,
  source: "curated",
  verified: true,
  repository,
  installs: undefined,
  needs,
  launch,
  blocked: "",
});
const npx = (...args: string[]): Launch => ({
  kind: "stdio",
  command: "npx",
  args: ["-y", ...args],
});
const uvx = (...args: string[]): Launch => ({ kind: "stdio", command: "uvx", args });
const remote = (url: string): Launch => ({ kind: "http", url });
const token: Need = { kind: "header", name: "Authorization", secret: true, required: false };
const MCP = "https://github.com/modelcontextprotocol/servers";

/** The offline list: well-known servers whose launch lines SyPi checked by hand. */
export const CURATED: readonly Server[] = [
  curated(
    "filesystem",
    "Filesystem",
    "Read, write and search files in the folders you allow.",
    "Model Context Protocol",
    "files",
    `${MCP}/tree/main/src/filesystem`,
    npx("@modelcontextprotocol/server-filesystem", "."),
  ),
  curated(
    "memory",
    "Memory",
    "A small knowledge graph the agent keeps between sessions.",
    "Model Context Protocol",
    "ai",
    `${MCP}/tree/main/src/memory`,
    npx("@modelcontextprotocol/server-memory"),
  ),
  curated(
    "sequential-thinking",
    "Sequential thinking",
    "Step-by-step problem solving that can revise earlier thoughts.",
    "Model Context Protocol",
    "ai",
    `${MCP}/tree/main/src/sequentialthinking`,
    npx("@modelcontextprotocol/server-sequential-thinking"),
  ),
  curated(
    "fetch",
    "Fetch",
    "Fetch a web page and return it as Markdown.",
    "Model Context Protocol",
    "web",
    `${MCP}/tree/main/src/fetch`,
    uvx("mcp-server-fetch"),
  ),
  curated(
    "git",
    "Git",
    "Read, search and manipulate a Git repository.",
    "Model Context Protocol",
    "dev",
    `${MCP}/tree/main/src/git`,
    uvx("mcp-server-git"),
  ),
  curated(
    "time",
    "Time",
    "Current time and time zone conversion.",
    "Model Context Protocol",
    "productivity",
    `${MCP}/tree/main/src/time`,
    uvx("mcp-server-time"),
  ),
  curated(
    "playwright",
    "Playwright",
    "Drive a real browser through accessibility snapshots.",
    "Microsoft",
    "web",
    "https://github.com/microsoft/playwright-mcp",
    npx("@playwright/mcp@latest"),
  ),
  curated(
    "context7",
    "Context7",
    "Up-to-date library documentation and code examples.",
    "Upstash",
    "dev",
    "https://github.com/upstash/context7",
    remote("https://mcp.context7.com/mcp"),
  ),
  curated(
    "github",
    "GitHub",
    "Issues, pull requests, code search and repositories on GitHub.",
    "GitHub",
    "dev",
    "https://github.com/github/github-mcp-server",
    remote("https://api.githubcopilot.com/mcp/"),
    [token],
  ),
  curated(
    "sentry",
    "Sentry",
    "Inspect errors and issues from your Sentry projects.",
    "Sentry",
    "cloud",
    "https://github.com/getsentry/sentry-mcp",
    remote("https://mcp.sentry.dev/mcp"),
  ),
  curated(
    "linear",
    "Linear",
    "Find and update issues and projects in Linear.",
    "Linear",
    "productivity",
    "https://linear.app/docs/mcp",
    remote("https://mcp.linear.app/mcp"),
  ),
  curated(
    "notion",
    "Notion",
    "Search and edit pages and databases in a Notion workspace.",
    "Notion",
    "productivity",
    "https://developers.notion.com/docs/mcp",
    remote("https://mcp.notion.com/mcp"),
  ),
  curated(
    "stripe",
    "Stripe",
    "Work with customers, payments and subscriptions in Stripe.",
    "Stripe",
    "cloud",
    "https://docs.stripe.com/mcp",
    remote("https://mcp.stripe.com"),
    [token],
  ),
];

const WORDS: readonly (readonly [Category, RegExp])[] = [
  ["files", /\b(file ?system|files?|folders?|directory|s3|storage|drive)\b/iu],
  ["data", /\b(sql|postgres|mysql|sqlite|mongo|database|redis|analytics|bigquery|data)\b/iu],
  ["cloud", /\b(aws|azure|gcp|cloud|kubernetes|docker|terraform|deploy|sentry|stripe)\b/iu],
  ["web", /\b(browser|web|scrape|crawl|fetch|http|search|url)\b/iu],
  ["dev", /\b(git|github|gitlab|code|lint|test|debug|ide|api|npm|build|developer)\b/iu],
  ["productivity", /\b(calendar|email|mail|notes?|tasks?|slack|jira|linear|notion|docs?)\b/iu],
  ["ai", /\b(memory|llm|prompt|reason|agent|embedding|model)\b/iu],
];

/** The first category whose words appear in the name or description. */
export function categoryOf(text: string): Category {
  return WORDS.find(([, pattern]) => pattern.test(text))?.[0] ?? "other";
}

/** The config-file key for a server: the part after the registry namespace. */
export function keyOf(name: string): string {
  const key = (name.split("/").pop() ?? name)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^[-.]+|[-.]+$/gu, "")
    .slice(0, 64);
  return key === "" || ["__proto__", "constructor", "prototype"].includes(key) ? "server" : key;
}
