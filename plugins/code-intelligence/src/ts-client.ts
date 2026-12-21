import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { API, DiagnosticCategory, type Diagnostic, type RetainedSourceFile } from "typescript/sync";
import type { SourceFile } from "typescript/ast";
import { TSC_MISSING, tscExecutable } from "./tsc-binary.ts";

/** One place the text stops being valid: one-based, inclusive lines. */
export interface SyntaxProblem {
  message: string;
  line: number;
  endLine: number;
}

let running: { api: API; executable: string } | undefined;

/** Whether the native compiler is available; nothing is spawned to find out. */
export const hasTypescript = (): boolean => tscExecutable() !== undefined;

/**
 * The one native compiler process of this plugin, started on first use and reused. Throws
 * `TSC_MISSING` when no compiler has been downloaded.
 */
function client(): API {
  const executable = tscExecutable();
  if (!executable) throw new Error(TSC_MISSING);
  if (running && running.executable !== executable) disposeTypescript();
  running ??= { api: new API({ tsserverPath: executable }), executable };
  return running.api;
}

/** Runs `work` against the shared client; a failed request drops the process so the next use starts a fresh one. */
function use<T>(work: (api: API) => T): T {
  const api = client();
  try {
    return work(api);
  } catch (error) {
    disposeTypescript();
    throw error;
  }
}

/** Stops the compiler process, if one was started. The plugin calls this when it shuts down. */
export function disposeTypescript(): void {
  const stale = running;
  running = undefined;
  try {
    stale?.api.close();
  } catch {
    // The process is already gone.
  }
}

/** Parses `text` as `fileName` (its extension picks TS, TSX or JS) and hands the tree to `read`; the tree is released afterwards, so `read` must not keep it. */
export function withSource<T>(fileName: string, text: string, read: (source: SourceFile) => T): T {
  const retained: RetainedSourceFile = use((api) => api.createSourceFile(fileName, text));
  try {
    return read(retained.sourceFile);
  } finally {
    retained.dispose();
  }
}

/** The syntax errors of `text`: parse errors only, no type checking. */
export function syntaxProblems(fileName: string, text: string): SyntaxProblem[] {
  const { diagnostics = [] } = use((api) =>
    api.transpileModule(text, { fileName, reportDiagnostics: true }),
  );
  // Positions are UTF-16 offsets, like the text's own.
  const lineAt = (at: number) => text.slice(0, at).split("\n").length;
  return diagnostics.map((found) => ({
    message: found.text,
    line: lineAt(found.pos),
    endLine: lineAt(found.end),
  }));
}

/** The project file TypeScript uses for the workspace, when it has one. */
export const workspaceConfig = (workspace: string): string | undefined =>
  ["tsconfig.json", "jsconfig.json"].map((name) => join(workspace, name)).find(existsSync);

/** LSP severities (1 error .. 4 hint) of the compiler's diagnostic categories. */
const SEVERITY = {
  [DiagnosticCategory.Error]: 1,
  [DiagnosticCategory.Warning]: 2,
  [DiagnosticCategory.Message]: 3,
  [DiagnosticCategory.Suggestion]: 4,
};

/**
 * Every finding of the workspace as a `workspace/diagnostic` report, the shape the per-file path
 * returns. The project is the workspace's tsconfig.json or jsconfig.json; without one the compiler
 * checks `files` (the workspace's TypeScript and JavaScript files) with default options. Findings
 * in files outside the workspace or in node_modules are left out.
 */
export function workspaceDiagnostics(workspace: string, files: () => string[]): unknown {
  const config = workspaceConfig(workspace);
  const found = use((api) => {
    const snapshot = config
      ? api.createSnapshot({ openProjects: [config] })
      : api.createSnapshot({
          createPrograms: [
            { rootFiles: files(), compilerOptions: { allowJs: true, noEmit: true } },
          ],
        });
    try {
      const program = config
        ? snapshot.getConfiguredProject(config)?.program
        : snapshot.operation.createdPrograms?.[0];
      if (!program) throw new Error(`TypeScript could not open ${config ?? "the workspace"}`);
      return [
        ...program.getConfigFileParsingDiagnostics(),
        ...program.getSyntacticDiagnostics(),
        ...program.getSemanticDiagnostics(),
        ...program.getSuggestionDiagnostics(),
      ];
    } finally {
      snapshot.dispose();
    }
  });
  const byFile = new Map<string, unknown[]>();
  for (const item of found as readonly Diagnostic[]) {
    const name = item.fileName;
    if (!name || !name.startsWith(`${workspace}/`) || name.includes("/node_modules/")) continue;
    const entries = byFile.get(name) ?? [];
    byFile.set(name, entries);
    entries.push({
      range: {
        start: {
          line: item.startPosition?.line ?? 0,
          character: item.startPosition?.character ?? 0,
        },
        end: { line: item.endPosition?.line ?? 0, character: item.endPosition?.character ?? 0 },
      },
      severity: SEVERITY[item.category as keyof typeof SEVERITY] ?? 1,
      code: item.code,
      message: item.text,
    });
  }
  return {
    items: [...byFile].map(([name, items]) => ({
      kind: "full",
      uri: pathToFileURL(name).href,
      items,
    })),
  };
}
