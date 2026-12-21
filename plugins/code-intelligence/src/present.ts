import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { editsOf, proposal } from "./edits.ts";
import { BUDGET, int, list, obj, size, str, Workspace, type Obj } from "./shape.ts";
import { plural } from "@synthryn/sypi/sdk/host";
import { DEFAULT_LIMITS } from "./limits.ts";
import { languageOfFile } from "./presets.ts";

export interface Request {
  file?: string;
  language?: string;
  name?: string;
  refactor?: string;
  action?: string;
}

const MAX_ROWS = 100;
const SNIPPET_CHARS = 500;
const MESSAGE_CHARS = 300;
const safe = (text: string) => text.replaceAll("/", "∕");

const headWithEllipsis = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit)}…` : text;
const fileOf = (uri: string): string | undefined => {
  try {
    return fileURLToPath(uri);
  } catch {
    return undefined;
  }
};

interface Place {
  file: string;
  first: number;
  last: number;
}

/** Where a definition or reference is, from the bundled service or a language server (zero-based lines). */
function placesOf(raw: unknown, ws: Workspace, wide: boolean): Place[] {
  const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return items.flatMap((item): Place[] => {
    const place = obj(item);
    if (!place) return [];
    const name = str(place["fileName"]);
    if (name !== "") {
      const span = obj(wide ? (place["contextSpan"] ?? place["textSpan"]) : place["textSpan"]);
      const [start, length] = [int(span?.["start"]), int(span?.["length"])];
      if (start === undefined || length === undefined) return [];
      const source = ws.source(name);
      return [
        {
          file: name,
          first: source.line(start),
          last: source.line(Math.max(start, start + length - 1)),
        },
      ];
    }
    const file = fileOf(str(place["uri"]) || str(place["targetUri"]));
    const range = obj(place["range"] ?? place["targetRange"]);
    const [from, to] = [obj(range?.["start"]), obj(range?.["end"])];
    const [first, last, ending] = [int(from?.["line"]), int(to?.["line"]), int(to?.["character"])];
    if (file === undefined || first === undefined || last === undefined) return [];
    return [{ file, first, last: ending === 0 && last > first ? last - 1 : last }];
  });
}

const LABELS: Record<string, string> = {
  definition: "definition",
  references: "references",
  implementation: "implementation",
  "type-definition": "type definition",
};

function locations(
  method: string,
  input: Request,
  raw: unknown,
  ws: Workspace,
  snippetLines: number,
): Obj {
  const places = placesOf(raw, ws, method === "definition");
  const matches: Obj[] = [];
  let bytes = 0;
  for (const place of places) {
    const rows = ws.source(place.file).rows;
    const shown = rows.slice(place.first, Math.min(place.last, place.first + snippetLines - 1) + 1);
    const found = {
      path: ws.path(place.file),
      startLine: place.first + 1,
      endLine: Math.max(place.last, place.first) + 1,
      text: headWithEllipsis(shown.join("\n").replace(/\r/gu, "").trimEnd(), SNIPPET_CHARS),
    };
    bytes += size(found) + 1;
    if (matches.length >= MAX_ROWS || bytes > BUDGET) break;
    matches.push(found);
  }
  return {
    language: input.language ?? languageOfFile(input.file ?? "") ?? "typescript",
    count: matches.length,
    files: new Set(matches.map((match) => match["path"])).size,
    truncated: matches.length < places.length,
    ...(places.length === 0 ? { message: `No ${LABELS[method] ?? method} found` } : {}),
    matches,
  };
}

const SEVERITY = ["error", "warning", "info", "hint"] as const;
const GLYPHS = { error: "✗", warning: "⚠", info: "●", hint: "○" };
const CATEGORY: Record<string, (typeof SEVERITY)[number]> = {
  Error: "error",
  Warning: "warning",
  Message: "info",
  Suggestion: "hint",
};

export interface Finding {
  path: string;
  line: number;
  severity: (typeof SEVERITY)[number];
  text: string;
}

export function findings(raw: unknown, ws: Workspace, file: string | undefined): Finding[] {
  const out: Finding[] = [];
  const language = (path: string, report: unknown) => {
    for (const item of list(report)) {
      const found = obj(item);
      const line = int(obj(obj(found?.["range"])?.["start"])?.["line"]);
      if (!found || line === undefined) continue;
      const code = str(found["code"]) || String(int(found["code"]) ?? "");
      out.push({
        path,
        line: line + 1,
        severity: SEVERITY[(int(found["severity"]) ?? 1) - 1] ?? "error",
        text: `${code} ${str(found["message"])}`.trim(),
      });
    }
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const found = obj(item);
      const name = str(found?.["file"]);
      const start = int(found?.["start"]);
      if (!found || name === "" || start === undefined) continue;
      out.push({
        path: ws.path(name),
        line: ws.source(name).line(start) + 1,
        severity: CATEGORY[str(found["category"])] ?? "error",
        text: `TS${String(found["code"])} ${str(found["message"])}`,
      });
    }
    return out;
  }
  const report = obj(raw);
  if (file) language(ws.path(file), report?.["items"]);
  else
    for (const entry of list(report?.["items"])) {
      const part = obj(entry);
      const path = fileOf(str(part?.["uri"]));
      if (path !== undefined) language(ws.path(path), part?.["items"]);
    }
  return out;
}

export function diagnosticsTable(items: Finding[]): Obj {
  const all = items.toSorted((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  const rows: string[][] = [];
  let bytes = 0;
  let previous = "";
  for (const found of all) {
    // A file's name is drawn once above its rows; a blank cell continues the file above.
    const row = [
      found.path === previous ? "" : found.path,
      String(found.line),
      `${GLYPHS[found.severity]} ${found.severity}`,
      headWithEllipsis(found.text.replace(/\s*\n\s*/gu, " "), MESSAGE_CHARS),
    ];
    bytes += size(row) + 1;
    if (rows.length >= MAX_ROWS || bytes > BUDGET) break;
    rows.push(row);
    previous = found.path;
  }
  const counts = SEVERITY.map(
    (name) => [name, all.filter((f) => f.severity === name).length] as const,
  )
    .filter(([, n]) => n > 0)
    .map(([name, n]) => (name === "info" ? `${String(n)} info` : plural(n, name)));
  const files = new Set(all.map((found) => found.path)).size;
  return {
    type: "diagnostics",
    summary:
      all.length === 0 ? "No diagnostics" : `${counts.join(", ")} in ${plural(files, "file")}`,
    count: all.length,
    truncated: rows.length < all.length,
    columns: ["file", "line", "severity", "message"],
    rows,
  };
}

const KINDS = [
  "",
  "file",
  "module",
  "namespace",
  "package",
  "class",
  "method",
  "property",
  "field",
  "constructor",
  "enum",
  "interface",
  "function",
  "variable",
  "constant",
  "string",
  "number",
  "boolean",
  "array",
  "object",
  "key",
  "null",
  "enum member",
  "struct",
  "event",
  "operator",
  "type parameter",
];

interface Symbol {
  path: string;
  name: string;
  kind: string;
  line: number;
  container: string;
}

/** The workspace's symbols as a file tree: file, then containing symbol, then the symbol itself. */
function symbols(raw: unknown, ws: Workspace): Obj {
  const found = list(raw).flatMap((item): Symbol[] => {
    const symbol = obj(item);
    const location = obj(symbol?.["location"]);
    const name = str(symbol?.["fileName"]);
    const file = name !== "" ? name : fileOf(str(location?.["uri"]));
    const line =
      name !== ""
        ? ws.source(name).line(int(obj(symbol?.["textSpan"])?.["start"]) ?? 0)
        : int(obj(obj(location?.["range"])?.["start"])?.["line"]);
    if (!symbol || file === undefined || line === undefined) return [];
    // The bundled service can name files outside the workspace (dependency sources); not workspace code.
    if (name !== "" && ws.path(name).startsWith("../")) return [];
    const kind =
      typeof symbol["kind"] === "number" ? (KINDS[symbol["kind"]] ?? "") : str(symbol["kind"]);
    return [
      {
        path: ws.path(file),
        name: str(symbol["name"]),
        kind,
        line: line + 1,
        container: str(symbol["containerName"]),
      },
    ];
  });
  const containers = new Set(
    found.filter((s) => s.container !== "").map((s) => `${s.path}\0${s.container}`),
  );
  const labels = new Map<string, string>();
  const label = (s: Symbol) =>
    `${safe(s.name)} (${s.kind === "" ? "" : `${s.kind}:`}${String(s.line)})`;
  for (const s of found)
    if (s.container === "" && !labels.has(`${s.path}\0${s.name}`))
      labels.set(`${s.path}\0${s.name}`, label(s));
  const entries = found.slice(0, MAX_ROWS).map((s) => {
    const parent =
      s.container === "" ? [] : [labels.get(`${s.path}\0${s.container}`) ?? safe(s.container)];
    return {
      path: [s.path, ...parent, label(s)].join("/"),
      dir: s.container === "" && containers.has(`${s.path}\0${s.name}`),
    };
  });
  return {
    type: "symbols",
    summary: found.length === 0 ? "No symbols found" : plural(found.length, "symbol"),
    count: entries.length,
    truncated: found.length > entries.length,
    entries,
  };
}

const HOVER_CHARS = 8000;

/** The text of a hover part: a string, marked-up content or a list of either. */
function hoverText(part: unknown): string {
  if (typeof part === "string") return part;
  if (Array.isArray(part)) return part.map(hoverText).filter(Boolean).join("\n\n");
  const value = obj(part)?.["value"];
  return typeof value === "string" ? value : "";
}

/** A hover from the bundled service (`contents` is already text) or a server's marked-up answer. */
function hover(raw: unknown): Obj {
  const found = hoverText(obj(raw)?.["contents"]).trim();
  return {
    type: "hover",
    summary: found === "" ? "No hover information" : "Hover information",
    count: found === "" ? 0 : 1,
    truncated: found.length > HOVER_CHARS,
    text: found.slice(0, HOVER_CHARS),
  };
}

/** A language server's code actions, numbered so one can be chosen by number. */
function codeActions(raw: unknown): Obj {
  const rows = list(raw).flatMap((item, index) => {
    const action = obj(item);
    const title = str(action?.["title"]);
    return action && title !== "" && action["disabled"] === undefined
      ? [
          [
            String(index + 1),
            str(action["kind"]) || "command",
            headWithEllipsis(title, MESSAGE_CHARS),
          ],
        ]
      : [];
  });
  return {
    type: "code-actions",
    summary:
      rows.length === 0 ? "No code actions apply" : `${plural(rows.length, "code action")} apply`,
    count: Math.min(rows.length, MAX_ROWS),
    truncated: rows.length > MAX_ROWS,
    columns: ["#", "kind", "title"],
    rows: rows.slice(0, MAX_ROWS),
  };
}

function refactors(raw: unknown): Obj {
  const rows = list(raw).flatMap((item) => {
    const refactor = obj(item);
    return list(refactor?.["actions"]).flatMap((entry) => {
      const action = obj(entry);
      return action && str(action["notApplicableReason"]) === ""
        ? [
            [
              str(refactor?.["name"]),
              str(action["name"]),
              headWithEllipsis(str(action["description"]), MESSAGE_CHARS),
            ],
          ]
        : [];
    });
  });
  return {
    type: "refactors",
    summary: rows.length === 0 ? "No refactors apply" : `${plural(rows.length, "refactor")} apply`,
    count: Math.min(rows.length, MAX_ROWS),
    truncated: rows.length > MAX_ROWS,
    columns: ["refactor", "action", "description"],
    rows: rows.slice(0, MAX_ROWS),
  };
}

/** A tool's raw answer as the typed result the cards draw (search matches, table, tree or diff). */
export function present(
  method: string,
  input: Request & { file?: string },
  raw: unknown,
  workspace: string,
  snippetLines = DEFAULT_LIMITS.snippetLines,
): Obj {
  const ws = new Workspace(workspace);
  switch (method) {
    case "diagnostics":
      return diagnosticsTable(
        findings(raw, ws, input.file === undefined ? undefined : resolve(ws.root, input.file)),
      );
    case "definition":
    case "references":
    case "implementation":
    case "type-definition":
      return locations(method, input, raw, ws, snippetLines);
    case "symbols":
      return symbols(raw, ws);
    case "hover":
      return hover(raw);
    case "code-actions":
      return codeActions(raw);
    case "rename": {
      const edits = editsOf(raw, ws);
      const old = new Set(edits.map((edit) => edit.oldText));
      const from = old.size === 1 ? [...old][0] : undefined;
      return proposal(
        `Rename ${from === undefined ? "" : `${from} → `}${input.name ?? ""}`.trim(),
        "rename",
        edits,
        ws,
      );
    }
    case "ast-edit":
      return input.refactor && input.action
        ? proposal(`${input.refactor}/${input.action}`, "refactor", editsOf(raw, ws), ws)
        : refactors(raw);
    default:
      throw new Error("Unsupported request");
  }
}
