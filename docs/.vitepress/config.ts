// Docs site for https://synthryn.com/sypi/docs/. The toolchain lives in web/ (`pnpm docs:dev`,
// `pnpm docs:build`), so this config imports nothing from it: a plain object, no `defineConfig`.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DOCS = fileURLToPath(new URL("..", import.meta.url));
const REPOSITORY = resolve(DOCS, "..");
const REPOSITORY_URL = "https://github.com/Synthryn/sypi/blob/master/";
// The pages import Vue from docs/, which has no node_modules above it: resolve it from web/, and
// bundle it into the server build, which runs from docs/ too.
const web = createRequire(resolve(REPOSITORY, "web/package.json"));
const VUE_ALIASES = [
  { find: /^vue$/u, replacement: web.resolve("vue/dist/vue.runtime.esm-bundler.js") },
  { find: /^vue\/server-renderer$/u, replacement: web.resolve("vue/server-renderer") },
];

/** The part of markdown-it's core state the link rewrite reads. */
interface State {
  env: { path: string };
  tokens: {
    children:
      | null
      | {
          type: string;
          attrGet(name: string): null | string;
          attrSet(name: string, value: string): void;
        }[];
  }[];
}

// Docs link to source, tests and plugin READMEs, which the site does not serve: send those to the
// repository, and fail the build (as VitePress does for pages) when the file is gone.
function repositoryLinks(state: State): void {
  for (const block of state.tokens)
    for (const token of block.children ?? []) {
      const href = token.type === "link_open" ? token.attrGet("href") : null;
      if (href === null || /^(?:[a-z][a-z+.-]*:|#|\/)/iu.test(href)) continue;
      const [path = "", hash] = href.split("#");
      const target = resolve(dirname(state.env.path), path);
      if (!relative(DOCS, target).startsWith("..") && target.endsWith(".md")) continue;
      if (!existsSync(target)) throw new Error(`${state.env.path}: dead link ${href}`);
      token.attrSet(
        "href",
        REPOSITORY_URL + relative(REPOSITORY, target) + (hash === undefined ? "" : `#${hash}`),
      );
    }
}

const page = (text: string, name: string) => ({ text, link: `/${name}` });
const group = (text: string, items: ReturnType<typeof page>[]) => ({
  text,
  collapsed: false,
  items,
});

const sidebar = [
  group("Getting started", [
    page("Install and first run", "getting-started"),
    ...(existsSync(resolve(DOCS, "development.md"))
      ? [page("Build from source", "development")]
      : []),
  ]),
  group("Using SyPi", [
    page("The composer", "composer"),
    page("Commands and actions", "actions"),
    page("Keyboard", "keyboard"),
    page("Context menus", "context-menus"),
    page("Agents and work", "agent-work"),
    page("Added directories", "directories"),
    page("Meta addresses", "addresses"),
    page("Saved prompts", "prompts"),
    page("Small screens", "responsive"),
    page("Phone and tablet over SSH", "phone"),
    page("Headless", "headless"),
    page("Editor server (ACP)", "acp"),
    page("Import conversation history", "import-history"),
  ]),
  group("Configuration", [
    page("Configuration", "configuration"),
    page("Themes", "themes"),
    page("Status line", "statusline"),
    page("Terminal and environment", "environment"),
    page("Rule files", "rule-files"),
    page("Import settings", "import-settings"),
  ]),
  group("Plugins & SDK", [
    page("Extensions, MCP and skills", "extensions"),
    page("MCP servers", "mcp"),
    page("Browser relay", "browser-relay"),
    page("Slots", "slots"),
    page("Plugin bundles", "plugin-bundles"),
    page("Plugin SDK", "plugin-sdk"),
    page("Plugin reference", "plugin-reference"),
    page("Embedding SyPi", "embedding"),
    page("Plugin lifecycle", "plugin-lifecycle"),
    page("Plugin installation", "plugin-installation"),
    page("Installation inspection", "plugin-installation-inspection"),
    page("Package releases", "plugin-release"),
  ]),
  group("Providers", [
    page("Providers and sign-in", "providers"),
    page("Provider routes", "provider-coverage"),
    page("Private provider selection", "private-provider-selection"),
    page("Prompt cache", "prompt-cache"),
  ]),
  group("Security", [
    page("Security", "security"),
    page("Threat model", "threat-model"),
    page("Remote access threat model", "remote-access-threat-model"),
    page("Permissions", "permissions"),
    page("OS enforcement probe", "os-enforcement-probe"),
  ]),
  group("Reference", [page("Command line", "cli"), page("What works", "capability-support")]),
];

export default {
  title: "SyPi",
  description: "A coding agent for your terminal, by Synthryn.",
  lang: "en",
  base: "/sypi/docs/",
  cleanUrls: true,
  appearance: "force-dark",
  outDir: "../web/dist/sypi/docs",
  cacheDir: "../web/.cache",
  head: [
    ["link", { rel: "icon", type: "image/svg+xml", href: "/sypi/docs/logo.svg" }],
    ["link", { rel: "preconnect", href: "https://fonts.googleapis.com" }],
    ["link", { rel: "preconnect", href: "https://fonts.gstatic.com", crossorigin: "" }],
    [
      "link",
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Kode+Mono:wght@400;500;600;700&display=swap",
      },
    ],
  ],
  vite: { resolve: { alias: VUE_ALIASES }, ssr: { noExternal: true } },
  markdown: {
    // The docs write placeholders such as <name> in prose; they are text, not HTML.
    html: false,
    config(md: { core: { ruler: { push(name: string, rule: (state: State) => void): void } } }) {
      md.core.ruler.push("repository-links", repositoryLinks);
    },
  },
  themeConfig: {
    logoLink: { link: "https://synthryn.com/sypi", target: "_self" },
    nav: [{ text: "GitHub", link: "https://github.com/Synthryn/sypi", noIcon: true }],
    sidebar,
    search: { provider: "local" },
    outline: { level: [2, 3] },
  },
};
