import { isAbsolute, join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
import { formatDiagnostic, formatHover, formatInlayLabel } from "./client.ts";
import type { InlayHint, WorkspaceSymbol } from "./client.ts";
import { formatLocation, uriToPath } from "./edits.ts";
import type { Position, Range } from "./edits.ts";
import { readCodeIntelConfig } from "./servers.ts";
import type { CodeIntelBackend } from "./backend.ts";

const parameters = Type.Object({
  op: Type.Union(
    [
      Type.Literal("rename"),
      Type.Literal("rename-preview"),
      Type.Literal("diagnostics"),
      Type.Literal("pull-diagnostics"),
      Type.Literal("defs"),
      Type.Literal("refs"),
      Type.Literal("hover"),
      Type.Literal("code-actions"),
      Type.Literal("symbols"),
      Type.Literal("inlay-hints"),
    ],
    {
      description:
        "rename · rename-preview (count sites first) · diagnostics (pushed) · " +
        "pull-diagnostics (on demand) · defs · refs · hover · code-actions · " +
        "symbols (project-wide) · inlay-hints",
    },
  ),
  path: Type.String({
    description: "File path (absolute or relative to cwd); also selects the language server",
  }),
  line: Type.Optional(Type.Number({ description: "0-based line (position ops / range start)" })),
  character: Type.Optional(
    Type.Number({ description: "0-based column (position ops / range start)" }),
  ),
  endLine: Type.Optional(
    Type.Number({ description: "0-based end line (code-actions/inlay-hints range)" }),
  ),
  endCharacter: Type.Optional(
    Type.Number({ description: "0-based end column (code-actions/inlay-hints range)" }),
  ),
  newName: Type.Optional(Type.String({ description: "New identifier (op:rename/rename-preview)" })),
  query: Type.Optional(Type.String({ description: "Fuzzy symbol query (op:symbols)" })),
  actionIndex: Type.Optional(
    Type.Number({ description: "1-based action to apply (op:code-actions); omit to list" }),
  ),
});

interface CodeIntelDetails {
  op: string;
  count: number;
}

function ok(
  text: string,
  op: string,
  count: number,
): {
  content: Array<{ type: "text"; text: string }>;
  details: CodeIntelDetails;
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

// LSP SymbolKind → label (common kinds; others render as "symbol").
const SYMBOL_KIND: Record<number, string> = {
  2: "module",
  3: "namespace",
  5: "class",
  6: "method",
  8: "field",
  9: "constructor",
  10: "enum",
  11: "interface",
  12: "function",
  13: "variable",
  14: "constant",
  23: "struct",
  26: "type",
};

function formatSymbol(symbol: WorkspaceSymbol): string {
  const kind = SYMBOL_KIND[symbol.kind] ?? "symbol";
  const container =
    symbol.containerName !== undefined && symbol.containerName !== ""
      ? ` (${symbol.containerName})`
      : "";
  return `${kind} ${symbol.name}${container}  ${formatLocation(symbol.location)}`;
}

function formatHint(hint: InlayHint): string {
  return `${hint.position.line + 1}:${hint.position.character + 1}  ${formatInlayLabel(hint.label)}`;
}

/** An explicit code-actions/inlay range, only when both endpoints are given. */
function explicitRange(params: {
  line?: number;
  character?: number;
  endLine?: number;
  endCharacter?: number;
}): Range | undefined {
  if (params.line === undefined || params.endLine === undefined) return undefined;
  return {
    start: { line: params.line, character: params.character ?? 0 },
    end: { line: params.endLine, character: params.endCharacter ?? 0 },
  };
}

/** Wire the `code_intel` tool, resolving a backend per workspace root. */
export function registerCodeIntel(
  api: ExtensionAPI,
  makeBackend: (root: string, servers: Record<string, string>) => CodeIntelBackend,
): void {
  const backends = new Map<string, CodeIntelBackend>();
  const backendFor = (root: string, servers: Record<string, string>): CodeIntelBackend => {
    const entries = Object.entries(servers).toSorted(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    const key = `${root}\u0000${JSON.stringify(entries)}`;
    const existing = backends.get(key);
    if (existing !== undefined) return existing;
    const created = makeBackend(root, servers);
    backends.set(key, created);
    return created;
  };

  api.registerTool({
    name: "code_intel",
    label: "Code Intel",
    description:
      "Language-server intelligence over a per-language server (TS/JS built in; " +
      "Python/Rust/Go and others attach on demand). op:rename renames a symbol " +
      "and propagates the edit across files (imports included); op:rename-preview " +
      "counts the sites a rename would touch without writing; op:diagnostics reads " +
      "pushed errors/warnings and op:pull-diagnostics fetches them on demand; " +
      "op:defs/op:refs locate a symbol; op:hover shows type/doc at a position; " +
      "op:code-actions lists server quick-fixes (pass actionIndex to apply one); " +
      "op:symbols fuzzy-searches project-wide (query); op:inlay-hints returns type/" +
      "parameter hints for a range (whole file by default). line/character are 0-based.",
    parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      // Surface a one-shot warning if the profile's `codeIntel.servers` block is
      // malformed; the backend independently falls back to env/defaults. `ctx` is
      // only here, so the warning is raised here rather than deep in the backend.
      const config = readCodeIntelConfig(ctx, (message) => {
        ctx.ui.notify(message, "warning");
      });
      const path = isAbsolute(params.path) ? params.path : join(ctx.cwd, params.path);
      const backend = backendFor(ctx.cwd, config.servers);
      try {
        if (params.op === "diagnostics" || params.op === "pull-diagnostics") {
          const result =
            params.op === "diagnostics"
              ? await backend.diagnostics(path)
              : await backend.pullDiagnostics(path);
          const body =
            result.items.length === 0
              ? "no diagnostics"
              : result.items.map((d) => formatDiagnostic(uriToPath(result.uri), d)).join("\n");
          return ok(body, params.op, result.items.length);
        }
        if (params.op === "symbols") {
          if (params.query === undefined || params.query === "") {
            return fail("op:symbols requires query");
          }
          const symbols = await backend.workspaceSymbols(params.query, path);
          const body = symbols.length === 0 ? "no symbols" : symbols.map(formatSymbol).join("\n");
          return ok(body, "symbols", symbols.length);
        }
        if (params.op === "inlay-hints") {
          const hints = await backend.inlayHints(path, explicitRange(params));
          const body = hints.length === 0 ? "no inlay hints" : hints.map(formatHint).join("\n");
          return ok(body, "inlay-hints", hints.length);
        }
        if (params.line === undefined || params.character === undefined) {
          return fail(`op:${params.op} requires line and character`);
        }
        const position: Position = { line: params.line, character: params.character };
        if (params.op === "rename" || params.op === "rename-preview") {
          if (params.newName === undefined || params.newName === "") {
            return fail(`op:${params.op} requires newName`);
          }
          if (params.op === "rename-preview") {
            const preview = await backend.renamePreview(path, position, params.newName);
            const body =
              preview.files === 0
                ? "rename would produce no edits"
                : `rename would touch ${preview.sites} site(s) across ${preview.files} file(s):\n${preview.paths.join(
                    "\n",
                  )}`;
            return ok(body, "rename-preview", preview.sites);
          }
          const changed = await backend.rename(path, position, params.newName);
          const body =
            changed.length === 0
              ? "rename produced no edits"
              : `renamed across ${changed.length} file(s):\n${changed.join("\n")}`;
          return ok(body, "rename", changed.length);
        }
        if (params.op === "hover") {
          const hover = await backend.hover(path, position);
          const text = hover === null ? "" : formatHover(hover);
          return ok(text === "" ? "no hover info" : text, "hover", text === "" ? 0 : 1);
        }
        if (params.op === "code-actions") {
          const range: Range = {
            start: position,
            end: {
              line: params.endLine ?? position.line,
              character: params.endCharacter ?? position.character,
            },
          };
          if (params.actionIndex === undefined) {
            const actions = await backend.codeActions(path, range);
            const body =
              actions.length === 0
                ? "no code actions"
                : actions.map((a, i) => `${i + 1}. ${a.title}`).join("\n");
            return ok(body, "code-actions", actions.length);
          }
          const result = await backend.applyCodeAction(path, range, params.actionIndex - 1);
          const body = result.applied
            ? `applied "${result.title}" across ${result.changed.length} file(s):\n${result.changed.join(
                "\n",
              )}`
            : `"${result.title}" has no direct edit to apply (command-only action)`;
          return ok(body, "code-actions", result.changed.length);
        }
        if (params.op === "defs" || params.op === "refs") {
          const locations =
            params.op === "defs"
              ? await backend.definitions(path, position)
              : await backend.references(path, position);
          const body =
            locations.length === 0
              ? `no ${params.op}`
              : locations.map((l) => formatLocation(l)).join("\n");
          return ok(body, params.op, locations.length);
        }
        // An op added to the union without a branch must fail loudly here.
        const never: never = params.op;
        return fail(`unknown op: ${String(never)}`);
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
  });
}
