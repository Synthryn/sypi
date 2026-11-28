import { readFileSync, realpathSync, statSync } from "node:fs";
import { extname, join, sep } from "node:path";
import type { Configuration } from "./config.ts";
import type { Event, Frame } from "./models.ts";

const MAX_FILE_BYTES = 1_000_000;
const LANGUAGES: Readonly<Record<string, string>> = {
  ".ts": "typescript",
  ".tsx": "tsx",
  ".js": "javascript",
  ".jsx": "jsx",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".rb": "ruby",
  ".go": "go",
  ".java": "java",
  ".kt": "kotlin",
  ".php": "php",
  ".rs": "rust",
  ".cs": "csharp",
  ".swift": "swift",
  ".ex": "elixir",
  ".c": "c",
  ".cpp": "cpp",
};

/** One line of a frame list: where it is and, when the workspace has the file, which file. */
export interface FrameRow {
  readonly location: string;
  readonly fn: string;
  readonly inApp: boolean;
  /** The workspace file (relative, `/`-separated) the frame's path maps to. */
  readonly path: string | undefined;
  readonly line: number;
}
/** The failing frame's code and where it came from. */
export interface Trace {
  readonly rows: readonly FrameRow[];
  /** What the call raised: `Type: message`. */
  readonly header: string;
  /** Lines around the failing one, the failing line marked; empty when no code is known. */
  readonly code: string;
  readonly language: string;
  /** Where `code` was read from. */
  readonly source: "workspace" | "event" | "none";
}

/** Files of the workspace, looked up from the paths a stack trace carries. */
export class Workspace {
  private readonly root: string;
  constructor(root: string) {
    this.root = realpathSync(root);
  }

  /** The file as a path relative to the workspace, when it is a regular file that really lies inside it. */
  private inside(path: string): string | undefined {
    try {
      const real = realpathSync(join(this.root, path));
      if (!real.startsWith(this.root + sep) || !statSync(real).isFile()) return undefined;
      return real
        .slice(this.root.length + 1)
        .split(sep)
        .join("/");
    } catch {
      return undefined;
    }
  }

  /**
   * The workspace file a frame's path names. The path loses its scheme, query and rewritten prefixes, then
   * leading folders one at a time until a file exists; at least `mapMinSegments` trailing segments must be
   * left, so a bare `index.js` in a deployment folder does not match an unrelated file.
   */
  map(frame: Frame, config: Configuration): string | undefined {
    for (const raw of [frame.absPath, frame.file]) {
      let path = raw
        .replace(/^[a-z][a-z0-9+.-]*:\/*(?=[^/])/iu, "/")
        .replace(/[?#].*$/u, "")
        .replaceAll("\\", "/");
      if (path === "") continue;
      for (const { from, to } of config.pathMap)
        if (path.startsWith(from)) {
          path = to + path.slice(from.length);
          break;
        }
      const inRoot = path.startsWith(`${this.root}/`) ? path.slice(this.root.length + 1) : path;
      const segments = inRoot.split("/").filter((part) => part !== "" && part !== ".");
      if (segments.includes("..")) continue;
      for (let at = 0; at < segments.length; at++) {
        if (at > 0 && segments.length - at < config.mapMinSegments) break;
        const found = this.inside(segments.slice(at).join("/"));
        if (found) return found;
      }
    }
    return undefined;
  }

  /** `radius` lines either side of `line`, the failing one marked; undefined when the file has no such line. */
  snippet(path: string, line: number, radius: number, mark: string): string | undefined {
    try {
      const file = join(this.root, path);
      if (statSync(file).size > MAX_FILE_BYTES) return undefined;
      const lines = readFileSync(file, "utf8").split("\n");
      if (line < 1 || line > lines.length) return undefined;
      return gutter(
        lines
          .slice(Math.max(0, line - 1 - radius), line + radius)
          .map((code, at) => [Math.max(1, line - radius) + at, code.replace(/\r$/u, "")]),
        line,
        mark,
      );
    } catch {
      return undefined;
    }
  }
}

const clip = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

/** Numbered lines, the one at `line` led by the mark and the others by blanks of the same width. */
function gutter(lines: readonly (readonly [number, string])[], line: number, mark: string): string {
  const width = String(lines.at(-1)?.[0] ?? line).length;
  const lead = " ".repeat(mark.length);
  return lines
    .map(
      ([number, code]) =>
        `${number === line ? mark : lead} ${String(number).padStart(width)} | ${clip(code, 200)}`,
    )
    .join("\n");
}

/** The frames of an event worth showing, the newest (the failing one) first. */
export function picked(frames: readonly Frame[], config: Configuration): Frame[] {
  const newest = frames.toReversed();
  const own = newest.filter((entry) => entry.inApp);
  return (config.inAppOnly && own.length > 0 ? own : newest).slice(0, config.framesShown);
}

const languageOf = (path: string, platform: string): string => LANGUAGES[extname(path)] ?? platform;

/** What an event says went wrong and where: the frame list, and the code at the failing frame. */
export function trace(
  found: Event | undefined,
  config: Configuration,
  workspace: Workspace | undefined,
): Trace {
  if (!found) return { rows: [], header: "", code: "", language: "", source: "none" };
  const frames = picked(found.frames, config);
  const rows = frames.map((entry): FrameRow => {
    const place = entry.file || entry.absPath || "?";
    return {
      location: entry.line > 0 ? `${place}:${entry.line}` : place,
      fn: entry.fn,
      inApp: entry.inApp,
      path: config.localFiles ? workspace?.map(entry, config) : undefined,
      line: entry.line,
    };
  });
  const header = [found.type, found.value].filter((part) => part !== "").join(": ");
  const top = frames[0];
  const topRow = rows[0];
  let code = "";
  let source: Trace["source"] = "none";
  let language = found.platform;
  if (top && topRow) {
    const local = topRow.path
      ? workspace?.snippet(topRow.path, top.line, config.frameContext, config.markGlyph)
      : undefined;
    if (local && topRow.path) {
      [code, source, language] = [local, "workspace", languageOf(topRow.path, found.platform)];
    } else {
      const near = top.context.filter(([at]) => Math.abs(at - top.line) <= config.frameContext);
      if (near.length > 0 && top.line > 0)
        [code, source, language] = [
          gutter(near, top.line, config.markGlyph),
          "event",
          languageOf(top.file, found.platform),
        ];
    }
  }
  return { rows, header, code, language, source };
}
