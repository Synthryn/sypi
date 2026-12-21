import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { Cache } from "../src/cache.ts";
import { Consumer } from "../src/consumer.ts";
import { Host, type Request } from "../src/host.ts";
import { Library } from "../src/library.ts";
import type { Node } from "../src/panel.ts";
import { Panel } from "../src/session.ts";

export interface Reply {
  readonly status?: number;
  readonly body: string;
}
const boxes: string[] = [];
const closers: (() => Promise<void>)[] = [];
export async function cleanup() {
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
  await Promise.all(closers.splice(0).map((close) => close()));
}

/** A temporary folder holding `files`; returns its real path. */
export function folder(files: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-docs-lookup-")));
  boxes.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** A fake registry: answers `host/path` routes over HTTP and keeps every path it was asked for. */
export async function registry(routes: Record<string, Reply>) {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    const key = (req.url ?? "").slice(1);
    seen.push(key);
    const reply = routes[key];
    res.writeHead(reply?.status ?? (reply ? 200 : 404), { "content-type": "text/plain" });
    res.end(reply?.body ?? "");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(
    () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no address");
  return { base: `http://127.0.0.1:${address.port}/`, seen };
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "docs-lookup" },
} as unknown as PluginHostInstance;

/** Destinations covering the five public registries. */
export const REGISTRIES = [
  "https://registry.npmjs.org/",
  "https://cdn.jsdelivr.net/npm/",
  "https://docs.rs/",
  "https://pypi.org/pypi/",
  "https://pkg.go.dev/",
];
export const settings = (extra: Record<string, unknown> = {}, urls = REGISTRIES) => ({
  destinations: urls.map((url, at) => ({
    destinationId: `d${at}`,
    destinationRevision: "rev",
    method: "GET",
    url,
  })),
  ...extra,
});

export interface Machine {
  /** The workspace folder. */
  readonly root: string;
  /** The home folder (caches of cargo and Go live here). */
  readonly home: string;
}

/** A consumer and panel over a fake host: settings come from `config`, GETs go to `fake` (or are refused). */
export function app(
  files: Record<string, string>,
  config: unknown = null,
  fake?: { base: string; cap?: number },
  clock: () => number = Date.now,
) {
  const root = folder(files);
  const home = folder();
  const panels: { children: Node[]; fallback: string }[] = [];
  const admitted: Record<string, unknown>[] = [];
  const gets: string[] = [];
  let revision = 0;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: config };
    if (method === "host.effect.admit") {
      admitted.push(params);
      const effect = params["effect"] as { kind: string; delivery?: { view: never } };
      if (effect.kind === "presentation.publish") {
        const view = effect.delivery?.view as unknown as {
          root: { children: Node[] };
          fallback: { text: string };
        };
        panels.push({ children: view.root.children, fallback: view.fallback.text });
      }
      return {
        actionId: `a${admitted.length}`,
        actionRevision: "r",
        remainingMs: params["remainingMs"],
      };
    }
    if (method === "host.effect.execute") {
      const effect = admitted.at(-1)?.["effect"] as Record<string, unknown>;
      if (effect["kind"] !== "network.request")
        return { status: "completed", value: { revision: "v2" } };
      const url = new URL(effect["url"] as string);
      gets.push(url.href);
      if (fake === undefined)
        return { status: "refused", effects: "none", reason: "no network in this test" };
      const response = await fetch(`${fake.base}${url.host}${url.pathname}`);
      const all = Buffer.from(await response.arrayBuffer());
      const cap = fake.cap ?? 49152;
      return {
        status: "completed",
        value: {
          statusCode: response.status,
          body: all.subarray(0, cap).toString("utf8"),
          truncated: all.length > cap,
          contentType: response.headers.get("content-type") ?? "",
        },
      };
    }
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const host = new Host(instance, request);
  const cache = new Cache(join(root, "data", "cache"), clock);
  const library = new Library(host, root, { home, vars: {} }, cache);
  const panel = new Panel(host, library, { registrationId: "r", revision: "v1" });
  const consumer = new Consumer(host, library, panel);
  const scope = (run = "run") =>
    ({
      runtimeId: "runtime",
      historyId: "history",
      sessionId: "session",
      profileId: "profile",
      runId: run,
      operationId: "op",
      generation: "generation",
      configRevision: `rev-${revision}`,
    }) as PluginHostScope;
  const action = (nodeId: string, value: unknown) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope("panel"),
      nodeId,
      value,
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  return {
    root,
    home,
    cache,
    panels,
    admitted,
    /** Every URL a network effect was asked for. */
    gets,
    call: (tool: string, input: unknown) =>
      consumer.invoke("occ", scope(), tool, input as never) as Promise<Record<string, unknown>>,
    open: (text = "") => consumer.invoke("occ", scope("panel"), "docs", { arguments: { text } }),
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    type: (nodeId: string, text: string) => action(nodeId, { kind: "input", text }),
    choose: (nodeId: string, optionId: string) => action(nodeId, { kind: "choice", optionId }),
    nodes: () => flat(panels.at(-1)?.children ?? []),
    texts: () =>
      flat(panels.at(-1)?.children ?? []).flatMap((node) =>
        node.kind === "text" ? [node.text] : [],
      ),
    nextConfig: (next: unknown) => {
      config = next;
      revision++;
    },
  };
}

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

/** The rows of a result as `column: value` objects would be: first cells only. */
export const firstCells = (result: Record<string, unknown>) =>
  (result["rows"] as string[][]).map((row) => row[0]);

/** A workspace with one installed library per ecosystem. */
export const WORKSPACE: Record<string, string> = {
  "package.json": JSON.stringify({
    dependencies: { zod: "^3.22.0", ms: "2.1.3" },
    devDependencies: { typescript: "^5.0.0" },
  }),
  "node_modules/zod/package.json": JSON.stringify({
    name: "zod",
    version: "3.22.4",
    types: "./index.d.ts",
  }),
  "node_modules/zod/README.md": [
    "# Zod",
    "",
    "Schema validation.",
    "",
    "## Installation",
    "",
    "Run `npm install zod`.",
    "",
    "```sh",
    "# not a heading",
    "```",
    "",
    "## Parsing data",
    "",
    "Call `schema.parse(value)` to validate. Throws a ZodError on failure.",
    "",
    "## Error handling",
    "",
    "Use safeParse to avoid exceptions.",
  ].join("\n"),
  "node_modules/zod/index.d.ts": [
    "/** Parses a value with a schema. */",
    "export declare function parse<T>(schema: Schema<T>, value: unknown): T;",
    "/** A schema describing data. */",
    "export interface Schema<T> {",
    "  parse(value: unknown): T;",
    "}",
    "export type Infer<S> = S extends Schema<infer T> ? T : never;",
  ].join("\n"),
  "pyproject.toml": [
    "[project]",
    'name = "demo"',
    'dependencies = ["requests>=2.0", "Flask[async]==3.0.0 ; python_version > \'3.8\'"]',
    "",
    "[project.optional-dependencies]",
    'test = ["pytest"]',
  ].join("\n"),
  ".venv/lib/python3.12/site-packages/requests-2.31.0.dist-info/METADATA": [
    "Metadata-Version: 2.1",
    "Name: requests",
    "Version: 2.31.0",
    "",
    "Requests",
    "========",
    "",
    "Python HTTP for Humans.",
    "",
    "Making requests",
    "---------------",
    "",
    "Use requests.get(url) to fetch a page.",
  ].join("\n"),
  ".venv/lib/python3.12/site-packages/requests-2.31.0.dist-info/top_level.txt": "requests\n",
  ".venv/lib/python3.12/site-packages/requests/__init__.py": [
    '"""Requests HTTP library. Send HTTP requests easily."""',
    "",
    "def get(url, params=None):",
    '    """Sends a GET request.',
    "",
    "    Returns a Response.",
    '    """',
    "    return None",
    "",
    "def _private():",
    '    """hidden"""',
  ].join("\n"),
  "Cargo.toml": [
    "[package]",
    'name = "app"',
    "",
    "[dependencies]",
    'serde = "1"',
    'tokio = { version = "1.30", features = ["full"] }',
    "",
    "[dev-dependencies.pretty_assertions]",
    'version = "1"',
  ].join("\n"),
  "Cargo.lock": [
    "[[package]]",
    'name = "serde"',
    'version = "1.0.200"',
    "",
    "[[package]]",
    'name = "tokio"',
    'version = "1.37.0"',
  ].join("\n"),
  "go.mod": [
    "module example.com/app",
    "",
    "go 1.22",
    "",
    "require (",
    "\tgithub.com/spf13/cobra v1.8.0",
    "\tgolang.org/x/text v0.14.0 // indirect",
    ")",
  ].join("\n"),
};

/** The cargo and Go caches under `home`. */
export const homeFiles = (home: string): void => {
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);
  };
  put(
    ".cargo/registry/src/index-1/serde-1.0.200/README.md",
    "# Serde\n\nSerialization framework.\n\n## Derive\n\nUse `#[derive(Serialize)]`.\n",
  );
  put(
    ".cargo/registry/src/index-1/serde-1.0.200/src/lib.rs",
    [
      "//! Crate-level docs about serde.",
      "//!",
      "//! Serialize data structures.",
      "",
      "/// Serializes a value to a string.",
      "#[inline]",
      "pub fn to_string<T>(value: &T) -> String {",
      "}",
      "pub fn undocumented() {}",
    ].join("\n"),
  );
  put("go/pkg/mod/github.com/spf13/cobra@v1.8.0/README.md", "# Cobra\n\nA CLI library.\n");
  put(
    "go/pkg/mod/github.com/spf13/cobra@v1.8.0/doc.go",
    [
      "// Package cobra builds command line apps.",
      "package cobra",
      "",
      "// Execute runs the root command.",
      "func Execute() error { return nil }",
      "",
      "// hidden helper.",
      "func helper() {}",
    ].join("\n"),
  );
};

export type App = ReturnType<typeof app>;
