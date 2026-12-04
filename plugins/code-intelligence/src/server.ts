import ts from "typescript";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import assert from "node:assert/strict";
import { createInterface } from "node:readline";

assert(process.argv[2], "Workspace required");
const root = realpathSync(process.argv[2]);
const within = (file: string) => {
  const path = realpathSync(resolve(root, file));
  const rel = relative(root, path);
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel))
    throw new Error("Outside workspace");
  return path;
};
const configPath = resolve(root, "tsconfig.json");
const config = ts.sys.fileExists(configPath)
  ? ts.readConfigFile(configPath, (path) => ts.sys.readFile(path))
  : { config: {} };
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root, {
  allowJs: true,
  noEmit: true,
});
// Text the language service actually analysed, so proposals are checked against that exact
// content rather than whatever is on disk when the proposal is assembled.
const analysed = new Map<string, { text: string; revision: string }>();
const analysedSource = (file: string) => {
  const known = analysed.get(file);
  if (known) return known;
  const text = ts.sys.readFile(file);
  assert(text !== undefined, "Proposal source unavailable");
  return { text, revision: createHash("sha256").update(text).digest("hex") };
};
const host: ts.LanguageServiceHost = {
  getScriptFileNames: () => parsed.fileNames,
  getScriptVersion: (file) => String(ts.sys.getModifiedTime?.(file)?.getTime() ?? 0),
  getScriptSnapshot: (file) => {
    const text = ts.sys.readFile(file);
    if (text === undefined) {
      analysed.delete(file);
      return undefined;
    }
    analysed.set(file, { text, revision: createHash("sha256").update(text).digest("hex") });
    return ts.ScriptSnapshot.fromString(text);
  },
  getCurrentDirectory: () => root,
  getCompilationSettings: () => parsed.options,
  getDefaultLibFileName: ts.getDefaultLibFilePath,
  fileExists: (path) => ts.sys.fileExists(path),
  readFile: (path) => ts.sys.readFile(path),
  readDirectory: (...args) => ts.sys.readDirectory(...args),
};
const service = ts.createLanguageService(host);
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const raw: unknown = JSON.parse(line);
  const field = (name: string): unknown =>
    typeof raw === "object" && raw !== null ? Reflect.get(raw, name) : undefined;
  const text = (name: string) => {
    const value = field(name);
    return typeof value === "string" ? value : undefined;
  };
  const number = (name: string) => {
    const value = field(name);
    return typeof value === "number" ? value : undefined;
  };
  const input = {
    id: number("id") ?? 0,
    method: text("method") ?? "",
    file: text("file"),
    position: number("position"),
    end: number("end"),
    name: text("name"),
    query: text("query"),
    refactor: text("refactor"),
    action: text("action"),
    to: text("to"),
  };
  try {
    const file = input.file ? within(input.file) : undefined;
    const position = input.position ?? 0;
    let value: unknown;
    switch (input.method) {
      case "diagnostics": {
        const files = file ? [file] : parsed.fileNames;
        value = files.flatMap((path) =>
          [...service.getSyntacticDiagnostics(path), ...service.getSemanticDiagnostics(path)].map(
            (d) => ({
              file: d.file?.fileName,
              start: d.start,
              length: d.length,
              code: d.code,
              category: ts.DiagnosticCategory[d.category],
              message: ts.flattenDiagnosticMessageText(d.messageText, "\n"),
            }),
          ),
        );
        break;
      }
      case "definition":
        assert(file);
        value = service.getDefinitionAtPosition(file, position) ?? [];
        break;
      case "references":
        assert(file);
        value = service.getReferencesAtPosition(file, position) ?? [];
        break;
      case "implementation":
        assert(file);
        value = service.getImplementationAtPosition(file, position) ?? [];
        break;
      case "type-definition":
        assert(file);
        value = service.getTypeDefinitionAtPosition(file, position) ?? [];
        break;
      case "hover": {
        assert(file);
        const info = service.getQuickInfoAtPosition(file, position);
        value = {
          contents: info
            ? [
                ts.displayPartsToString(info.displayParts),
                ts.displayPartsToString(info.documentation),
              ]
                .filter(Boolean)
                .join("\n\n")
            : "",
        };
        break;
      }
      case "rename-file": {
        assert(file && input.to);
        value = service.getEditsForFileRename(file, input.to, {}, {}).flatMap((edit) =>
          edit.textChanges.map((change) => {
            const source = analysedSource(edit.fileName);
            return {
              file: within(edit.fileName),
              revision: source.revision,
              start: change.span.start,
              length: change.span.length,
              oldText: source.text.slice(change.span.start, change.span.start + change.span.length),
              newText: change.newText,
            };
          }),
        );
        break;
      }
      case "symbols":
        // Declaration files (the language's own lib.*.d.ts) are not workspace code and would fill the cap.
        value = service.getNavigateToItems(input.query ?? "", 100, undefined, true);
        break;
      case "rename": {
        assert(file);
        const scanner = ts.createScanner(
          ts.ScriptTarget.Latest,
          false,
          ts.LanguageVariant.Standard,
          input.name ?? "",
        );
        if (
          !input.name ||
          scanner.scan() !== ts.SyntaxKind.Identifier ||
          scanner.getTextPos() !== input.name.length
        )
          throw new Error("Invalid identifier");
        const info = service.getRenameInfo(file, position, { allowRenameOfImportPath: false });
        if (!info.canRename) throw new Error(info.localizedErrorMessage);
        value = (service.findRenameLocations(file, position, false, false, true) ?? []).map(
          (location) => {
            const source = analysedSource(location.fileName);
            return {
              file: within(location.fileName),
              revision: source.revision,
              start: location.textSpan.start,
              length: location.textSpan.length,
              oldText: source.text.slice(
                location.textSpan.start,
                location.textSpan.start + location.textSpan.length,
              ),
              newText: `${location.prefixText ?? ""}${input.name}${location.suffixText ?? ""}`,
            };
          },
        );
        break;
      }
      case "ast-edit": {
        assert(file);
        const range = { pos: position, end: input.end ?? position };
        if (!input.refactor || !input.action) {
          value = service.getApplicableRefactors(file, range, {});
        } else {
          const result = service.getEditsForRefactor(
            file,
            {},
            range,
            input.refactor,
            input.action,
            {},
          );
          if (!result) throw new Error("Refactor unavailable");
          value = result.edits.flatMap((edit) =>
            edit.textChanges.map((change) => {
              const source = analysedSource(edit.fileName);
              return {
                file: within(edit.fileName),
                revision: source.revision,
                start: change.span.start,
                length: change.span.length,
                oldText: source.text.slice(
                  change.span.start,
                  change.span.start + change.span.length,
                ),
                newText: change.newText,
              };
            }),
          );
        }
        break;
      }
      default:
        throw new Error("Unsupported request");
    }
    process.stdout.write(`${JSON.stringify({ id: input.id, value })}\n`);
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ id: input.id, error: String(error) })}\n`);
  }
});
lines.on("close", () => {
  service.dispose();
  process.exit(0);
});
