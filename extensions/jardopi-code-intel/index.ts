/**
 * jardopi-code-intel — LSP as one tool (PLAN ext #20).
 *
 * ONE `code_intel` tool (op: rename|diagnostics|defs|refs) over a language
 * server spawned per workspace, JSON-RPC on stdio. Landed first: rename (with
 * cross-file import propagation via the server's WorkspaceEdit) and live
 * diagnostics; defs/refs share the same tool (L2). The backend is injectable so
 * the tool is tested without a running server; the default backend spawns
 * `typescript-language-server --stdio` for TS/JS. State (nothing persisted) and
 * edits stay in the user's files only on an explicit rename (L3).
 */
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  applyWorkspaceEdit,
  type FileIO,
  formatLocation,
  type Location,
  pathToUri,
  type Position,
  uriToPath,
  type WorkspaceEdit,
} from "./edits.ts";
import {
  type Diagnostic,
  formatDiagnostic,
  LspClient,
  toLocationArray,
  type Transport,
} from "./client.ts";

const DIAGNOSTICS_TIMEOUT_MS = 3000;

export interface DiagnosticsResult {
  uri: string;
  items: Diagnostic[];
}

/** What the tool needs; real impl spawns a server, tests inject a fake. */
export interface CodeIntelBackend {
  diagnostics(path: string): Promise<DiagnosticsResult>;
  rename(path: string, position: Position, newName: string): Promise<string[]>;
  definitions(path: string, position: Position): Promise<Location[]>;
  references(path: string, position: Position): Promise<Location[]>;
  dispose(): void;
}

interface LanguageServer {
  command: string;
  args: string[];
  languageId: string;
}

const TS_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

function serverFor(path: string): LanguageServer | undefined {
  const dot = path.lastIndexOf(".");
  const ext = dot === -1 ? "" : path.slice(dot);
  if (!TS_EXTENSIONS.has(ext)) return undefined;
  const command = process.env["JARDOPI_TS_LSP"] ?? "typescript-language-server";
  const languageId =
    ext === ".js" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs"
      ? "javascript"
      : "typescript";
  return { command, args: ["--stdio"], languageId };
}

// stdio errors (e.g. EPIPE after the server dies) are reported via the child's
// own error/exit handlers; swallow the duplicates so an unhandled stream
// "error" can't crash the host process.
function ignoreStreamError(): void {}

function spawnTransport(command: string, args: string[], cwd: string): Transport {
  const child = spawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
  let disposed = false;
  let failed: Error | undefined;
  let onError: ((error: Error) => void) | undefined;
  const failTransport = (error: Error): void => {
    if (disposed || failed !== undefined) return;
    failed = error;
    onError?.(error);
  };
  child.on("error", (error) => {
    const notFound = "code" in error && error.code === "ENOENT";
    failTransport(
      notFound
        ? new Error(
            `code_intel: ${command} not found — install it ` +
              `(npm i -g typescript-language-server typescript) or set JARDOPI_TS_LSP`,
          )
        : error,
    );
  });
  child.on("exit", (code, signal) => {
    failTransport(
      new Error(`code_intel: ${command} exited unexpectedly (${signal ?? `code ${code ?? "?"}`})`),
    );
  });
  child.stdin?.on("error", ignoreStreamError);
  child.stdout?.on("error", ignoreStreamError);
  return {
    send: (data) => {
      if (disposed || failed !== undefined) return;
      child.stdin?.write(data);
    },
    onData: (handler) => {
      child.stdout?.on("data", handler);
    },
    onError: (handler) => {
      onError = handler;
      if (failed !== undefined) handler(failed);
    },
    dispose: () => {
      disposed = true;
      child.kill();
    },
  };
}

const realIO: FileIO = {
  read: (path) => readFileSync(path, "utf8"),
  write: (path, content) => {
    writeFileSync(path, content);
  },
};

/** Default backend: one lazily-initialized language server per workspace root. */
export class SpawnBackend implements CodeIntelBackend {
  private client: LspClient | undefined;
  private ready: Promise<LspClient> | undefined;
  private readonly opened = new Set<string>();

  constructor(
    private readonly root: string,
    private readonly connect: (server: LanguageServer, root: string) => Transport = (s, r) =>
      spawnTransport(s.command, s.args, r),
    private readonly io: FileIO = realIO,
  ) {}

  private async ensureClient(server: LanguageServer): Promise<LspClient> {
    if (this.ready === undefined) {
      this.ready = (async () => {
        const client = new LspClient(this.connect(server, this.root));
        await client.initialize(pathToUri(this.root));
        this.client = client;
        return client;
      })();
    }
    return this.ready;
  }

  private async open(path: string): Promise<{ client: LspClient; uri: string }> {
    const server = serverFor(path);
    if (server === undefined) throw new Error(`no language server for ${path}`);
    const client = await this.ensureClient(server);
    const uri = pathToUri(path);
    if (!this.opened.has(uri)) {
      client.didOpen(uri, server.languageId, this.io.read(path));
      this.opened.add(uri);
    }
    return { client, uri };
  }

  async diagnostics(path: string): Promise<DiagnosticsResult> {
    const { client, uri } = await this.open(path);
    return { uri, items: await client.waitForDiagnostics(uri, DIAGNOSTICS_TIMEOUT_MS) };
  }

  async rename(path: string, position: Position, newName: string): Promise<string[]> {
    const { client, uri } = await this.open(path);
    const edit = (await client.rename(uri, position, newName)) as WorkspaceEdit | null;
    if (edit === null) return [];
    return applyWorkspaceEdit(edit, this.io);
  }

  async definitions(path: string, position: Position): Promise<Location[]> {
    const { client, uri } = await this.open(path);
    return toLocationArray(await client.definition(uri, position));
  }

  async references(path: string, position: Position): Promise<Location[]> {
    const { client, uri } = await this.open(path);
    return (await client.references(uri, position)) ?? [];
  }

  dispose(): void {
    this.client?.dispose();
  }
}

const parameters = Type.Object({
  op: Type.Union(
    [
      Type.Literal("rename"),
      Type.Literal("diagnostics"),
      Type.Literal("defs"),
      Type.Literal("refs"),
    ],
    { description: "rename symbol · diagnostics for a file · defs/refs of a symbol" },
  ),
  path: Type.String({ description: "File path (absolute or relative to cwd)" }),
  line: Type.Optional(Type.Number({ description: "0-based line (rename/defs/refs)" })),
  character: Type.Optional(Type.Number({ description: "0-based column (rename/defs/refs)" })),
  newName: Type.Optional(Type.String({ description: "New identifier (op:rename)" })),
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

/** Wire the `code_intel` tool, resolving a backend per workspace root. */
export function registerCodeIntel(
  pi: ExtensionAPI,
  makeBackend: (root: string) => CodeIntelBackend,
): void {
  const backends = new Map<string, CodeIntelBackend>();
  const backendFor = (root: string): CodeIntelBackend => {
    const existing = backends.get(root);
    if (existing !== undefined) return existing;
    const created = makeBackend(root);
    backends.set(root, created);
    return created;
  };

  pi.registerTool({
    name: "code_intel",
    label: "Code Intel",
    description:
      "Language-server intelligence. op:rename renames a symbol and propagates " +
      "the edit across files (imports included); op:diagnostics lists a file's " +
      "errors/warnings; op:defs and op:refs locate a symbol's definition and " +
      "references. line/character are 0-based.",
    parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const path = isAbsolute(params.path) ? params.path : join(ctx.cwd, params.path);
      const backend = backendFor(ctx.cwd);
      try {
        if (params.op === "diagnostics") {
          const result = await backend.diagnostics(path);
          const body =
            result.items.length === 0
              ? "no diagnostics"
              : result.items.map((d) => formatDiagnostic(uriToPath(result.uri), d)).join("\n");
          return ok(body, "diagnostics", result.items.length);
        }
        if (params.line === undefined || params.character === undefined) {
          return fail(`op:${params.op} requires line and character`);
        }
        const position: Position = { line: params.line, character: params.character };
        if (params.op === "rename") {
          if (params.newName === undefined || params.newName === "") {
            return fail("op:rename requires newName");
          }
          const changed = await backend.rename(path, position, params.newName);
          const body =
            changed.length === 0
              ? "rename produced no edits"
              : `renamed across ${changed.length} file(s):\n${changed.join("\n")}`;
          return ok(body, "rename", changed.length);
        }
        const locations =
          params.op === "defs"
            ? await backend.definitions(path, position)
            : await backend.references(path, position);
        const body =
          locations.length === 0
            ? `no ${params.op}`
            : locations.map((l) => formatLocation(l)).join("\n");
        return ok(body, params.op, locations.length);
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
  });
}

export default function (pi: ExtensionAPI): void {
  registerCodeIntel(pi, (root) => new SpawnBackend(root));
}
