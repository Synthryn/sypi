type Piece = { title: string; text: string };

const CHUNK_CHARS = 4000;
const clipChunk = (text: string) =>
  text.length > CHUNK_CHARS ? `${text.slice(0, CHUNK_CHARS)}\n…` : text;

/** Declarations of a `.d.ts`: each top-level `export`/`declare` with the doc comment above it. */
function typescript(text: string): Piece[] {
  const lines = text.split(/\r?\n/u);
  const pieces: Piece[] = [];
  let current: { title: string; lines: string[] } | undefined;
  let pending: string[] = [];
  let comment = false;
  const flush = () => {
    if (current)
      pieces.push({ title: current.title, text: clipChunk(current.lines.join("\n").trim()) });
    current = undefined;
  };
  for (const line of lines) {
    if (comment) {
      pending.push(line);
      comment = !line.includes("*/");
      continue;
    }
    if (line.startsWith("/**")) {
      flush();
      pending = [line];
      comment = !line.includes("*/");
      continue;
    }
    const declaration =
      /^(?:export\s+)?(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(function|class|interface|type|const|let|var|enum|namespace|module)\s+([\w$]+)/u.exec(
        line,
      );
    if (declaration && !/^\s/u.test(line)) {
      flush();
      current = { title: `${declaration[1]} ${declaration[2]}`, lines: [...pending, line] };
      pending = [];
    } else if (/^export\s/u.test(line)) {
      flush();
      current = { title: line.replace(/\s+/gu, " ").slice(0, 60), lines: [...pending, line] };
      pending = [];
    } else {
      if (current) current.lines.push(...pending, line);
      pending = [];
    }
  }
  flush();
  return pieces;
}

/** The `//!` crate docs of a Rust file and each public item with its `///` docs. */
function rust(text: string, overview: string): Piece[] {
  const lines = text.split(/\r?\n/u);
  const crate = lines
    .filter((line) => /^\s*\/\/!/u.test(line))
    .map((line) => line.replace(/^\s*\/\/! ?/u, ""))
    .join("\n")
    .trim();
  const pieces: Piece[] = crate === "" ? [] : [{ title: overview, text: clipChunk(crate) }];
  let docs: string[] = [];
  for (const line of lines) {
    const doc = /^\s*\/\/\/ ?(.*)$/u.exec(line);
    if (doc) {
      docs.push(doc[1] as string);
      continue;
    }
    if (/^\s*#\[/u.test(line)) continue;
    const item =
      /^\s*pub(?:\([a-z]+\))?\s+(?:async\s+|unsafe\s+|const\s+)*(fn|struct|enum|trait|type|const|mod|static|union)\s+([\w]+)/u.exec(
        line,
      );
    if (item && docs.length > 0)
      pieces.push({
        title: `${item[1]} ${item[2]}`,
        text: clipChunk(`${docs.join("\n")}\n\n${line.trim()}`),
      });
    docs = [];
  }
  return pieces;
}

const docstring = (source: string) =>
  /^\s*[rRuUbB]*("""|''')([\s\S]*?)\1/u.exec(source)?.[2]?.replace(/^\n+/u, "").trimEnd();

/** A Python module's docstring and the docstring of each top-level class and function. */
function python(text: string, overview: string): Piece[] {
  const pieces: Piece[] = [];
  const module = docstring(text);
  if (module !== undefined && module !== "")
    pieces.push({ title: overview, text: clipChunk(module) });
  for (const match of text.matchAll(/^(?:async\s+)?(def|class)\s+(\w+)[^\n]*?:[ \t]*\n/gmu)) {
    if (match[2]?.startsWith("_") && match[2] !== "__init__") continue;
    const body = text.slice((match.index ?? 0) + match[0].length);
    const doc = docstring(body.slice(0, 6000));
    if (doc === undefined || doc === "") continue;
    const dedented = doc
      .split("\n")
      .map((line) => line.replace(/^ {4}/u, ""))
      .join("\n");
    pieces.push({
      title: `${match[1]} ${match[2]}`,
      text: clipChunk(`${match[0].trim()}\n${dedented}`),
    });
  }
  return pieces;
}

/** The package comment of a Go file and each exported function and type with its comment. */
function go(text: string, overview: string): Piece[] {
  const lines = text.split(/\r?\n/u);
  const pieces: Piece[] = [];
  let comment: string[] = [];
  for (const line of lines) {
    const doc = /^\s*\/\/ ?(.*)$/u.exec(line);
    if (doc) {
      comment.push(doc[1] as string);
      continue;
    }
    if (/^package\s/u.test(line) && comment.length > 0)
      pieces.push({ title: overview, text: clipChunk(comment.join("\n")) });
    const item = /^(func)\s+(?:\([^)]*\)\s*)?([A-Z]\w*)|^(type|var|const)\s+([A-Z]\w*)/u.exec(line);
    if (item && comment.length > 0) {
      const kind = item[1] ?? item[3];
      const name = item[2] ?? item[4];
      pieces.push({
        title: `${kind} ${name}`,
        text: clipChunk(`${comment.join("\n")}\n\n${line.trim()}`),
      });
    }
    comment = [];
  }
  return pieces;
}

/** The pieces of a source file's documentation, by language. */
export function splitCode(language: string, text: string, overview: string): Piece[] {
  switch (language) {
    case "ts":
      return typescript(text);
    case "rust":
      return rust(text, overview);
    case "python":
      return python(text, overview);
    case "go":
      return go(text, overview);
    default:
      return [{ title: overview, text: clipChunk(text) }];
  }
}
