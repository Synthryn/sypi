/**
 * jardopi-code-intel/edits — LSP position/edit math, pure.
 *
 * Applying a server's rename means turning a `WorkspaceEdit` (ranges + new text
 * across many files) into new file contents. That math — URI↔path, sorting
 * edits so earlier ones don't shift later offsets, splicing text — is isolated
 * here so it is testable without a language server. It never touches the disk;
 * callers supply read/write.
 */

export interface Position {
  line: number;
  character: number;
}

export interface Range {
  start: Position;
  end: Position;
}

export interface TextEdit {
  range: Range;
  newText: string;
}

export interface Location {
  uri: string;
  range: Range;
}

export interface WorkspaceEdit {
  changes?: Record<string, TextEdit[]>;
  documentChanges?: Array<{ textDocument: { uri: string }; edits: TextEdit[] }>;
}

/** `file:///a/b.ts` → `/a/b.ts` (decoded). Non-file URIs pass through. */
export function uriToPath(uri: string): string {
  if (!uri.startsWith("file://")) return uri;
  return decodeURIComponent(uri.slice("file://".length));
}

/** `/a/b.ts` → `file:///a/b.ts`. */
export function pathToUri(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `file://${normalized.split("/").map(encodeURIComponent).join("/")}`;
}

/** Flatten a WorkspaceEdit into per-URI edit lists. */
export function editsByUri(edit: WorkspaceEdit): Map<string, TextEdit[]> {
  const out = new Map<string, TextEdit[]>();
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

function positionToOffset(text: string, position: Position): number {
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
export function applyTextEdits(content: string, edits: readonly TextEdit[]): string {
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

export interface FileIO {
  read(path: string): string;
  write(path: string, content: string): void;
}

/** Apply a WorkspaceEdit to disk via injected IO; returns changed paths. */
export function applyWorkspaceEdit(edit: WorkspaceEdit, io: FileIO): string[] {
  const changed: string[] = [];
  for (const [uri, edits] of editsByUri(edit)) {
    const path = uriToPath(uri);
    let content: string;
    try {
      content = io.read(path);
    } catch {
      continue;
    }
    io.write(path, applyTextEdits(content, edits));
    changed.push(path);
  }
  return changed.toSorted();
}

/** Render an LSP Location as `path:line:col` (1-based for humans). */
export function formatLocation(location: Location): string {
  return `${uriToPath(location.uri)}:${location.range.start.line + 1}:${
    location.range.start.character + 1
  }`;
}
