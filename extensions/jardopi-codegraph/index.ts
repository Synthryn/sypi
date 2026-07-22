/**
 * jardopi-codegraph — native code graph, one tool.
 *
 * ONE `codegraph` tool (op: search|node|callers|callees|impact|explore|files|
 * status) over a dependency-free heuristic TS/JS index (see indexer.ts). The
 * index is built by walking the repo, cached in memory per cwd, and persisted
 * under `~/.pi/agent/jardopi/codegraph/<slug>.json` (L3 — never in the user's
 * repo), rebuilt when files change or on `refresh`. No MCP, no external binary,
 * no runtime deps — the query surface is one token-lean tool (L2).
 *
 * `codegraph.autoIndex` (profile, default off): when set, `session_start`
 * kicks off a background build/refresh via the same lazy `getIndex` machinery
 * a tool call would use, deferred a tick so it never blocks startup, and with
 * any failure swallowed — a warm cache on the next tool call, nothing more.
 */
import { type Dirent, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { activeProfile, projectSlug, readProfile, stateDir } from "../../core/index.ts";
import {
  buildIndex,
  buildRepoMap,
  type CallSite,
  type CodeIndex,
  computeImpact,
  explore,
  findCallees,
  findCallers,
  findDeadSymbols,
  getNode,
  listFiles,
  searchSymbols,
} from "./indexer.ts";

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  ".pi",
  ".next",
  "vendor",
]);
const MAX_FILES = 5000;
const MAX_FILE_BYTES = 512 * 1024;

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot);
}

/** Walk `root`, returning repo-relative path → source for indexable files. */
export function readRepoFiles(root: string): Map<string, string> {
  const files = new Map<string, string>();
  const stack: string[] = [root];
  while (stack.length > 0 && files.size < MAX_FILES) {
    const dir = stack.pop();
    if (dir === undefined) break;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name) && !entry.name.startsWith(".")) stack.push(full);
        continue;
      }
      if (!entry.isFile() || !SOURCE_EXTENSIONS.has(extensionOf(entry.name))) continue;
      try {
        if (statSync(full).size > MAX_FILE_BYTES) continue;
        files.set(relative(root, full).split(sep).join("/"), readFileSync(full, "utf8"));
      } catch {
        continue;
      }
    }
  }
  return files;
}

/** True if any indexed file is newer than the snapshot, or the set changed. */
function isStale(root: string, index: CodeIndex): boolean {
  const current = readRepoFiles(root);
  if (current.size !== index.files.length) return true;
  for (const file of index.files) {
    if (!current.has(file)) return true;
    try {
      if (statSync(join(root, file)).mtimeMs > index.builtAt) return true;
    } catch {
      return true;
    }
  }
  return false;
}

function loadSnapshot(path: string): CodeIndex | undefined {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as CodeIndex;
    if (Array.isArray(parsed.defs) && Array.isArray(parsed.refs)) return parsed;
  } catch {
    return undefined;
  }
  return undefined;
}

const memo = new Map<string, CodeIndex>();

/** Get the index for `cwd`, using memory/disk cache unless stale or refreshing. */
export function getIndex(cwd: string, now: number, refresh: boolean): CodeIndex {
  const snapshotPath = join(stateDir("codegraph"), `${projectSlug(cwd)}.json`);
  if (!refresh) {
    const cached = memo.get(cwd);
    if (cached !== undefined && !isStale(cwd, cached)) return cached;
    const disk = loadSnapshot(snapshotPath);
    if (disk !== undefined && !isStale(cwd, disk)) {
      memo.set(cwd, disk);
      return disk;
    }
  }
  const index = buildIndex(readRepoFiles(cwd), now);
  memo.set(cwd, index);
  try {
    writeFileSync(snapshotPath, JSON.stringify(index));
  } catch {
    // Cache is an optimization; a write failure must not break the query.
  }
  return index;
}

/** Reset the in-memory cache (test seam). */
export function clearIndexCache(): void {
  memo.clear();
}

/**
 * Whether the active profile requests a background auto-index on
 * `session_start` (default: false). Read defensively — an absent/malformed
 * `codegraph` block is simply "off", never a startup failure (the verify/queue
 * precedent).
 */
export function autoIndexEnabled(cwd?: string): boolean {
  return readProfile(activeProfile(cwd))?.codegraph?.autoIndex === true;
}

const parameters = Type.Object({
  op: Type.Union(
    [
      Type.Literal("search"),
      Type.Literal("node"),
      Type.Literal("callers"),
      Type.Literal("callees"),
      Type.Literal("impact"),
      Type.Literal("explore"),
      Type.Literal("dead-symbol"),
      Type.Literal("repo-map"),
      Type.Literal("files"),
      Type.Literal("status"),
    ],
    { description: "which structural query to run" },
  ),
  query: Type.Optional(Type.String({ description: "fuzzy symbol query (op:search)" })),
  symbol: Type.Optional(
    Type.String({ description: "symbol name (op:node|callers|callees|impact|explore)" }),
  ),
  limit: Type.Optional(Type.Number({ description: "max results (op:search, default 20)" })),
  depth: Type.Optional(Type.Number({ description: "transitive depth (op:impact, default 3)" })),
  focus: Type.Optional(
    Type.Array(Type.String(), {
      description: "file path fragments to personalize the map toward (op:repo-map)",
    }),
  ),
  budget: Type.Optional(
    Type.Number({ description: "token budget for the map (op:repo-map, default 1000)" }),
  ),
  refresh: Type.Optional(Type.Boolean({ description: "rebuild the index before querying" })),
});

interface CodegraphDetails {
  op: string;
  count: number;
}

function ok(
  text: string,
  op: string,
  count: number,
): {
  content: Array<{ type: "text"; text: string }>;
  details: CodegraphDetails;
} {
  return { content: [{ type: "text", text }], details: { op, count } };
}

function fail(message: string): {
  content: Array<{ type: "text"; text: string }>;
  details: undefined;
  isError: true;
} {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

function renderCallSites(sites: readonly CallSite[]): string {
  return sites
    .map((site) => `${site.file}:${site.line}${site.enclosing ? `  in ${site.enclosing}` : ""}`)
    .join("\n");
}

export default function (pi: ExtensionAPI): void {
  pi.registerTool({
    name: "codegraph",
    label: "Code Graph",
    description:
      "Structural code queries over a native TS/JS index. op:search finds symbols; " +
      "op:node shows a symbol's definitions; op:callers/callees/impact/explore trace " +
      "relationships; op:dead-symbol flags exported functions/classes with zero callers; " +
      "op:repo-map returns a PageRanked, budget-bounded signature map (focus toward files " +
      "in play); op:files lists indexed files; op:status shows index stats. " +
      "Pass refresh:true to rebuild after big changes.",
    parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const index = getIndex(ctx.cwd, Date.now(), params.refresh ?? false);
      const needsSymbol =
        params.op === "node" ||
        params.op === "callers" ||
        params.op === "callees" ||
        params.op === "impact" ||
        params.op === "explore";
      if (needsSymbol && (params.symbol === undefined || params.symbol === "")) {
        return fail(`op:${params.op} requires a symbol`);
      }
      const symbol = params.symbol ?? "";

      if (params.op === "search") {
        if (params.query === undefined || params.query === "")
          return fail("op:search requires a query");
        const hits = searchSymbols(index, params.query, params.limit ?? 20);
        const body =
          hits.length === 0
            ? "no matching symbols"
            : hits.map((d) => `${d.kind} ${d.name}  ${d.file}:${d.line}`).join("\n");
        return ok(body, "search", hits.length);
      }
      if (params.op === "node") {
        const defs = getNode(index, symbol);
        const body =
          defs.length === 0
            ? `no symbol named ${symbol}`
            : defs
                .map(
                  (d) => `${d.kind} ${d.name}  ${d.file}:${d.line}-${d.endLine}\n  ${d.signature}`,
                )
                .join("\n");
        return ok(body, "node", defs.length);
      }
      if (params.op === "callers") {
        const sites = findCallers(index, symbol);
        return ok(
          sites.length === 0 ? `no callers of ${symbol}` : renderCallSites(sites),
          "callers",
          sites.length,
        );
      }
      if (params.op === "callees") {
        const callees = findCallees(index, symbol);
        return ok(
          callees.length === 0 ? `${symbol} calls nothing indexed` : callees.join("\n"),
          "callees",
          callees.length,
        );
      }
      if (params.op === "impact") {
        const nodes = computeImpact(index, symbol, params.depth ?? 3);
        const body =
          nodes.length === 0
            ? `nothing depends on ${symbol}`
            : nodes
                .map((n) => `${"  ".repeat(n.depth - 1)}${n.name} (depth ${n.depth})`)
                .join("\n");
        return ok(body, "impact", nodes.length);
      }
      if (params.op === "explore") {
        const n = explore(index, symbol);
        if (n.node.length === 0) return fail(`no symbol named ${symbol}`);
        const def = n.node[0];
        const body = [
          def ? `${def.kind} ${def.name}  ${def.file}:${def.line}` : symbol,
          `callers (${n.callers.length}):`,
          renderCallSites(n.callers) || "  —",
          `callees (${n.callees.length}): ${n.callees.join(", ") || "—"}`,
        ].join("\n");
        return ok(body, "explore", n.callers.length + n.callees.length);
      }
      if (params.op === "dead-symbol") {
        const dead = findDeadSymbols(index);
        const body =
          dead.length === 0
            ? "no unreferenced exported functions or classes"
            : dead.map((d) => `${d.kind} ${d.name}  ${d.file}:${d.line}`).join("\n");
        return ok(body, "dead-symbol", dead.length);
      }
      if (params.op === "repo-map") {
        const map = buildRepoMap(index, params.focus ?? [], params.budget ?? 1000);
        const empty =
          index.defs.length === 0
            ? "no symbols indexed"
            : "budget too small to fit any signature — raise `budget`";
        return ok(map.count === 0 ? empty : map.text, "repo-map", map.count);
      }
      if (params.op === "files") {
        const files = listFiles(index);
        return ok(files.map((f) => `${f.defs}\t${f.file}`).join("\n"), "files", files.length);
      }
      const builtAgo = Math.round((Date.now() - index.builtAt) / 1000);
      const body = `files: ${index.files.length}\nsymbols: ${index.defs.length}\nrefs: ${index.refs.length}\nbuilt: ${builtAgo}s ago`;
      return ok(body, "status", index.defs.length);
    },
  });

  pi.on("session_start", (_event, ctx): void => {
    if (!autoIndexEnabled(ctx.cwd)) return;
    const cwd = ctx.cwd;
    // Deferred a tick so the handler returns immediately — the (synchronous,
    // potentially slow) repo walk never blocks session startup — and dispatched
    // fire-and-forget: a background index refresh must never surface or crash
    // the session on failure.
    setTimeout(() => {
      try {
        getIndex(cwd, Date.now(), false);
      } catch {
        // best-effort background refresh only
      }
    }, 0);
  });
}
