/**
 * sypi-code-intel/edits: pure LSP position and edit calculations.
 *
 * Edits are sorted so earlier edits do not shift later offsets. The module does
 * not access the disk. Callers supply read and write functions, so tests do not
 * need a language server.
 */
import { isAbsolute, relative, sep } from "node:path";
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isPosition(value) {
  if (!isRecord(value)) return false;
  const { line, character } = value;
  return (
    typeof line === "number" &&
    Number.isSafeInteger(line) &&
    line >= 0 &&
    typeof character === "number" &&
    Number.isSafeInteger(character) &&
    character >= 0
  );
}
function isRange(value) {
  if (!isRecord(value) || !isPosition(value["start"]) || !isPosition(value["end"])) return false;
  const { start, end } = value;
  return start.line < end.line || (start.line === end.line && start.character <= end.character);
}
function isTextEdit(value) {
  return isRecord(value) && isRange(value["range"]) && typeof value["newText"] === "string";
}
function isFileUri(value) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    decodeURIComponent(url.pathname);
    return url.protocol === "file:" && url.hostname === "" && url.pathname.startsWith("/");
  } catch {
    return false;
  }
}
function isTextDocumentChange(value) {
  if (!isRecord(value) || !isRecord(value["textDocument"])) return false;
  return (
    isFileUri(value["textDocument"]["uri"]) &&
    Array.isArray(value["edits"]) &&
    value["edits"].every(isTextEdit)
  );
}
/** Runtime gate for untrusted language-server WorkspaceEdit responses. */
export function isWorkspaceEdit(value) {
  if (!isRecord(value)) return false;
  const changes = value["changes"];
  const documentChanges = value["documentChanges"];
  if (changes === undefined && documentChanges === undefined) return false;
  if (changes !== undefined && documentChanges !== undefined) return false;
  if (changes !== undefined) {
    return (
      isRecord(changes) &&
      Object.entries(changes).every(
        ([uri, edits]) => isFileUri(uri) && Array.isArray(edits) && edits.every(isTextEdit),
      )
    );
  }
  return Array.isArray(documentChanges) && documentChanges.every(isTextDocumentChange);
}
/** `file:///a/b.ts` → `/a/b.ts` (decoded). Non-file URIs pass through. */
export function uriToPath(uri) {
  if (!uri.startsWith("file://")) return uri;
  return decodeURIComponent(uri.slice("file://".length));
}
/** `/a/b.ts` → `file:///a/b.ts`. */
export function pathToUri(path) {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `file://${normalized.split("/").map(encodeURIComponent).join("/")}`;
}
export function editsByUri(edit) {
  const out = new Map();
  if (!isWorkspaceEdit(edit)) return out;
  if (edit.changes !== undefined) {
    for (const [uri, edits] of Object.entries(edit.changes)) out.set(uri, [...edits]);
  }
  if (edit.documentChanges !== undefined) {
    for (const change of edit.documentChanges) {
      const existing = out.get(change.textDocument.uri) ?? [];
      out.set(change.textDocument.uri, [...existing, ...change.edits]);
    }
  }
  return out;
}
function positionToOffset(text, position) {
  let offset = 0;
  let line = 0;
  while (line < position.line) {
    const nl = text.indexOf("\n", offset);
    if (nl === -1) return text.length;
    offset = nl + 1;
    line += 1;
  }
  return Math.min(offset + position.character, text.length);
}
/** Apply a file's TextEdits to its content (later positions first). */
export function applyTextEdits(content, edits) {
  const ordered = [...edits].toSorted((a, b) => {
    if (a.range.start.line !== b.range.start.line) return b.range.start.line - a.range.start.line;
    return b.range.start.character - a.range.start.character;
  });
  let result = content;
  for (const edit of ordered) {
    const start = positionToOffset(result, edit.range.start);
    const end = positionToOffset(result, edit.range.end);
    result = result.slice(0, start) + edit.newText + result.slice(end);
  }
  return result;
}
function isContained(root, target) {
  const fromRoot = relative(root, target);
  return (
    fromRoot === "" ||
    (fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot))
  );
}
/** Apply a WorkspaceEdit to files contained by `root`; returns changed canonical paths. */
export function applyWorkspaceEdit(edit, root, io) {
  let canonicalRoot;
  try {
    canonicalRoot = io.realpath(root);
  } catch {
    return [];
  }
  const targets = [];
  for (const [uri, edits] of editsByUri(edit)) {
    let path;
    try {
      path = io.realpath(uriToPath(uri));
    } catch {
      return [];
    }
    if (!isContained(canonicalRoot, path)) return [];
    targets.push({ path, edits });
  }
  const prepared = [];
  for (const { path, edits } of targets) {
    try {
      const original = io.read(path);
      prepared.push({ path, original, updated: applyTextEdits(original, edits) });
    } catch {
      return [];
    }
  }
  const written = [];
  try {
    for (const { path, original, updated } of prepared) {
      io.write(path, updated);
      written.push({ path, original });
    }
  } catch {
    for (const { path, original } of written.toReversed()) {
      try {
        io.write(path, original);
      } catch {
        // The caller still gets a refusal; preserve every rollback attempt.
      }
    }
    return [];
  }
  return prepared.map(({ path }) => path).toSorted();
}
/** Render an LSP Location as `path:line:col` (1-based for humans). */
export function formatLocation(location) {
  return `${uriToPath(location.uri)}:${location.range.start.line + 1}:${location.range.start.character + 1}`;
}
