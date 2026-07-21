/**
 * jardopi-toolresult/condensers — the per-tool prune rules.
 *
 * Concrete, deterministic condensers for the noisiest tools, each registered into
 * the registry as one more `Transform` — so a new noisy tool plugs in by
 * adding a rule here, never by touching the single tool_result hook.
 *
 *   - `mcpTrim`      — verbose MCP JSON → its signal-bearing fields: envelope/
 *     protocol-noise keys dropped, oversized string leaves and long arrays capped.
 *     Non-JSON MCP text (directory listings, rendered trees) collapses to head +
 *     tail with the middle elided — generic coverage for any MCP tool, so a big
 *     plain-text listing can't slip below the oversized-dump threshold uncondensed.
 *     The real payoff given the standing MCP surface. Lossy → unfold restores it.
 *   - `mysqlCondense`— a big `mysql` result set → `fields` + `rowCount` + the first
 *     rows, the rest elided with a count. Lossy.
 *   - `swaggerCondense` — an OpenAPI spec dump → a compact `METHOD /path — summary`
 *     endpoint list (schemas/examples dropped); non-spec JSON → the generic prune.
 *   - `webCondense`  — fetched web/article text → whitespace-normalized (collapsed
 *     blank-line runs, trailing space stripped). Lossless: no stash needed, and it
 *     composes with the oversized-dump fallback for a genuinely huge page.
 *
 * The mysql/swagger/web rules match their EXACT first-party tool names. A DB, API,
 * or page reached through an MCP server (`mcp__server__tool`) is deliberately left
 * to `mcpTrim` above — such a result is generic MCP JSON, `mcpTrim` runs first and
 * caps its oversized leaves/arrays, so broadening the exact-name rules to MCP names
 * would only double-handle what is already condensed. A design boundary, not a gap.
 *
 * All rules are pure string→string (the hook owns stashing), and each declines
 * (returns undefined) unless it actually shrinks the result, so a rule can never
 * make output larger or fire on a shape it doesn't understand.
 */
import type { Transform, TransformResult, TransformState } from "./registry.ts";

/** Below this token size a verbose-JSON result is left verbatim (few tokens → keep). */
const CONDENSER_MIN_TOKENS = 400;
/** Web output is chattier; only normalize once it's genuinely large. */
const WEB_MIN_TOKENS = 800;
/** mysql rows kept before eliding the tail. */
const MYSQL_KEEP_ROWS = 20;

/** Whether `name` is an MCP-namespaced tool (`mcp__server__tool`, `mcp-…`). */
function isMcpTool(name: string): boolean {
  return /^mcp[_-]/i.test(name);
}

/** Cheap gate: does `text` look like a JSON object/array (first non-space is {/[)? */
function looksJson(text: string): boolean {
  const head = text.trimStart()[0];
  return head === "{" || head === "[";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

interface PruneOpts {
  readonly maxStringLen: number;
  readonly maxArrayItems: number;
  readonly dropKeys: ReadonlySet<string>;
}

interface PruneResult {
  readonly value: unknown;
  readonly dropped: boolean;
}

/**
 * Recursively prune a parsed JSON value: truncate over-long string leaves, cap
 * long arrays (tail replaced by an elision sentinel), and drop `dropKeys`. Pure;
 * `dropped` reports whether anything was actually trimmed so a caller can decline
 * a no-op.
 */
function pruneValue(value: unknown, opts: PruneOpts): PruneResult {
  if (typeof value === "string") {
    if (value.length <= opts.maxStringLen) return { value, dropped: false };
    const kept = value.slice(0, opts.maxStringLen);
    return { value: `${kept}… (${value.length - opts.maxStringLen} chars elided)`, dropped: true };
  }
  if (Array.isArray(value)) {
    const arr: readonly unknown[] = value;
    let dropped = false;
    const items: unknown[] = arr.slice(0, opts.maxArrayItems).map((item) => {
      const pruned = pruneValue(item, opts);
      if (pruned.dropped) dropped = true;
      return pruned.value;
    });
    if (arr.length > opts.maxArrayItems) {
      items.push(`… ${arr.length - opts.maxArrayItems} more items elided`);
      dropped = true;
    }
    return { value: items, dropped };
  }
  if (isRecord(value)) {
    let dropped = false;
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (opts.dropKeys.has(key)) {
        dropped = true;
        continue;
      }
      const pruned = pruneValue(child, opts);
      if (pruned.dropped) dropped = true;
      out[key] = pruned.value;
    }
    return { value: out, dropped };
  }
  return { value, dropped: false };
}

/** MCP prune: cap oversized leaves + drop protocol/envelope-noise keys. */
const MCP_OPTS: PruneOpts = {
  maxStringLen: 400,
  maxArrayItems: 10,
  dropKeys: new Set(["_meta", "annotations", "$schema", "jsonrpc"]),
};

/** Generic JSON prune for non-spec swagger payloads. */
const JSON_OPTS: PruneOpts = {
  maxStringLen: 400,
  maxArrayItems: 15,
  dropKeys: new Set(["$schema"]),
};

/** Re-serialize a pruned value, declining if it didn't actually get smaller. */
function emitPruned(
  parsed: unknown,
  opts: PruneOpts,
  original: string,
  note: string,
): TransformResult | undefined {
  const { value, dropped } = pruneValue(parsed, opts);
  if (!dropped) return undefined;
  const text = JSON.stringify(value, null, 2);
  if (text.length >= original.length) return undefined;
  return { text, lossy: true, note };
}

/** Non-JSON MCP output keeps this many lines from the head / tail. */
const MCP_HEAD_LINES = 25;
const MCP_TAIL_LINES = 5;

/**
 * Non-JSON MCP text (a directory listing, a rendered tree) → head + tail with
 * the middle elided. The generic fallback for any MCP tool whose output isn't
 * JSON: without it a big plain-text listing under `oversizedDump`'s threshold
 * escaped every condenser. Declines on short output or when it wouldn't shrink.
 */
function collapseMcpText(state: TransformState): TransformResult | undefined {
  const lines = state.text.split("\n");
  if (lines.length <= MCP_HEAD_LINES + MCP_TAIL_LINES + 5) return undefined;
  const elided = lines.length - MCP_HEAD_LINES - MCP_TAIL_LINES;
  const text = [
    ...lines.slice(0, MCP_HEAD_LINES),
    `… ${elided} lines elided …`,
    ...lines.slice(lines.length - MCP_TAIL_LINES),
  ].join("\n");
  if (text.length >= state.text.length) return undefined;
  return { text, lossy: true, note: `${elided} of ${lines.length} MCP output lines elided` };
}

/** Verbose MCP JSON → signal-bearing fields; non-JSON MCP text → head + tail.
 * Lossy → hook stashes the original. */
export const mcpTrim: Transform = {
  name: "mcp-trim",
  match: (state: TransformState): boolean =>
    isMcpTool(state.toolName) && state.tokens > CONDENSER_MIN_TOKENS,
  run: (state): TransformResult | undefined => {
    if (looksJson(state.text)) {
      const parsed = tryParseJson(state.text);
      if (parsed !== undefined) {
        return emitPruned(
          parsed,
          MCP_OPTS,
          state.text,
          "MCP result trimmed to signal-bearing fields",
        );
      }
      // JSON-looking but unparseable → treat as text and fall through.
    }
    return collapseMcpText(state);
  },
};

/** Big mysql result set → fields + rowCount + first rows, tail elided. Lossy. */
export const mysqlCondense: Transform = {
  name: "mysql-condense",
  match: (state: TransformState): boolean =>
    state.toolName === "mysql" && state.tokens > CONDENSER_MIN_TOKENS && looksJson(state.text),
  run: (state): TransformResult | undefined => {
    const parsed = tryParseJson(state.text);
    if (!isRecord(parsed)) return undefined;
    const rows = parsed["rows"];
    if (!Array.isArray(rows) || rows.length <= MYSQL_KEEP_ROWS) return undefined;
    const all: readonly unknown[] = rows;
    const elided = all.length - MYSQL_KEEP_ROWS;
    const trimmed = {
      fields: parsed["fields"],
      rowCount: parsed["rowCount"] ?? all.length,
      rows: all.slice(0, MYSQL_KEEP_ROWS),
      _elided: `${elided} of ${all.length} rows elided — unfold to restore`,
    };
    const text = JSON.stringify(trimmed, null, 2);
    if (text.length >= state.text.length) return undefined;
    return {
      text,
      lossy: true,
      note: `mysql result trimmed to first ${MYSQL_KEEP_ROWS} of ${all.length} rows`,
    };
  },
};

/** OpenAPI path-item keys that are HTTP operations (the rest — parameters, $ref,
 * summary, description, servers — are NOT methods and must be skipped). */
const HTTP_METHODS = new Set(["get", "put", "post", "delete", "patch", "head", "options", "trace"]);

/** Extract a `METHOD /path — summary` line list from an OpenAPI `paths` object. */
function endpointLines(paths: Record<string, unknown>): string[] {
  const lines: string[] = [];
  for (const [route, ops] of Object.entries(paths)) {
    if (!isRecord(ops)) continue;
    for (const [method, op] of Object.entries(ops)) {
      if (!HTTP_METHODS.has(method.toLowerCase())) continue; // skip non-method keys
      const label = isRecord(op) ? (op["summary"] ?? op["operationId"]) : undefined;
      const suffix = typeof label === "string" && label !== "" ? ` — ${label}` : "";
      lines.push(`${method.toUpperCase()} ${route}${suffix}`);
    }
  }
  return lines;
}

/** OpenAPI spec dump → compact endpoint list; non-spec JSON → generic prune. Lossy. */
export const swaggerCondense: Transform = {
  name: "swagger-condense",
  match: (state: TransformState): boolean =>
    state.toolName === "swagger" && state.tokens > CONDENSER_MIN_TOKENS && looksJson(state.text),
  run: (state): TransformResult | undefined => {
    const parsed = tryParseJson(state.text);
    if (!isRecord(parsed)) return undefined;
    const paths = parsed["paths"];
    if (isRecord(paths)) {
      const lines = endpointLines(paths);
      if (lines.length === 0) return undefined;
      const text = `OpenAPI endpoints (${lines.length}):\n${lines.join("\n")}`;
      if (text.length >= state.text.length) return undefined;
      return { text, lossy: true, note: `swagger spec condensed to ${lines.length} endpoints` };
    }
    return emitPruned(parsed, JSON_OPTS, state.text, "swagger JSON pruned to signal fields");
  },
};

/** Collapse blank-line runs and strip trailing whitespace — lossless web normalize. */
function normalizeWeb(text: string): string {
  const out: string[] = [];
  let blanks = 0;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/[ \t]+$/, "");
    if (line === "") {
      blanks += 1;
      if (blanks > 1) continue;
    } else {
      blanks = 0;
    }
    out.push(line);
  }
  return out.join("\n");
}

/**
 * Fetched web text → whitespace-normalized. Marked `lossy:false` DELIBERATELY: only
 * insignificant whitespace (blank-line runs, trailing spaces) is dropped, so prose
 * meaning is fully preserved. The exact original whitespace is intentionally NOT
 * recoverable — it carries no signal, so a lossless normalize (no stash) is the
 * correct call here, not an oversight. If the page is ALSO oversized, `oversizedDump`
 * still stashes and reverses that separate, genuinely-lossy truncation.
 */
export const webCondense: Transform = {
  name: "web-condense",
  match: (state: TransformState): boolean =>
    state.toolName === "web" && state.tokens > WEB_MIN_TOKENS,
  run: (state): TransformResult | undefined => {
    const text = normalizeWeb(state.text);
    return text === state.text ? undefined : { text, lossy: false };
  },
};
