/**
 * Compact, maple-themed rendering for Pi's built-in tools (read/grep/find/ls/
 * write/edit/bash): re-registers each with the shared card renderers from
 * `core/toolcard`. Execute, schema, and prompt metadata are inherited
 * untouched (zero added tokens; only the TUI block changes). Pi's officially
 * supported "Overriding Built-in Tools" path; remove the extension (or run
 * `sypi --no-builtin-tools`) to restore native rendering.
 */
import type { TSchema } from "typebox";
import type { ExtensionAPI, ThemeColor, ToolDefinition } from "@synthryn/sypi-coding-agent";
import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
} from "@synthryn/sypi-coding-agent";
import {
  type CardInput,
  renderCallLine as coreRenderCallLine,
  renderToolCard,
  type ToolCardSpec,
  toolCardRenderers,
} from "../../core/toolcard.ts";
import type { Fg } from "../../core/card.ts";
import { frameCard } from "../../core/tui/card.ts";
import {
  diffBody,
  langFromPath,
  parseDiffLine,
  SPLIT_MIN_WIDTH,
  tokenize,
} from "../../core/tui/diff.ts";
import { homedir } from "node:os";

// Re-export symbols this extension's tests import from here, sourced from
// core/tui/diff.ts and core/toolcard.ts.
export { diffBody, frameCard, langFromPath, parseDiffLine, SPLIT_MIN_WIDTH, tokenize };
export { type CardInput, readDurationMs, resultText, stampStart } from "../../core/toolcard.ts";
export { formatDuration } from "@synthryn/sypi-coding-agent";
export { type Fg } from "../../core/card.ts";

// ── palette + glyphs ─────────────────────────────────────────────────────────

type Family = "read" | "edit" | "bash";

/** Tool → visual family (colour group). */
const FAMILY: Record<string, Family> = {
  read: "read",
  grep: "read",
  find: "read",
  ls: "read",
  write: "edit",
  edit: "edit",
  bash: "bash",
};

/** Family → maple theme token that yields its hue (cyan / peach / purple). */
const FAMILY_COLOR: Record<Family, ThemeColor> = {
  read: "mdQuote", // maple cyan
  edit: "syntaxType", // maple peach
  bash: "syntaxKeyword", // maple purple
};

/** Nerd Font (nf-fa) glyph per tool: same font range the statusline uses. */
const ICON: Record<string, string> = {
  read: "", // nf-fa-file-text-o
  grep: "", // nf-fa-search
  find: "", // nf-fa-search
  ls: "", // nf-fa-folder
  write: "", // nf-fa-pencil
  edit: "", // nf-fa-pencil
  bash: "", // nf-fa-terminal
};

/** Longest built-in name, for target alignment. */
const NAME_WIDTH = 5;

/**
 * How each built-in names itself on the live indicator. Declared here, beside
 * the registration, because the tool knows what it does — the indicator reads
 * these rather than deriving a verb from a tool name.
 */
const VERB: Record<string, string> = {
  read: "reading",
  grep: "searching",
  find: "finding",
  ls: "listing",
  write: "writing",
  edit: "editing",
  bash: "running",
};

// ── pure helpers (exported for tests) ────────────────────────────────────────

const HOME = homedir();

function shortPath(path: string): string {
  if (path === HOME) return "~";
  return path.startsWith(`${HOME}/`) ? `~${path.slice(HOME.length)}` : path;
}

function strField(args: unknown, key: string): string | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const value = (args as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

/** The concrete target shown after the tool name (path / command / pattern). */
export function describeTarget(name: string, args: unknown): string {
  if (name === "bash") return (strField(args, "command") ?? "").replace(/\s+/g, " ").trim();
  if (name === "grep" || name === "find") {
    const pattern = strField(args, "pattern") ?? "";
    const path = strField(args, "path");
    return path !== undefined && path !== "" ? `${pattern} · ${shortPath(path)}` : pattern;
  }
  const path = strField(args, "path");
  return path !== undefined ? shortPath(path) : "";
}

function diffCounts(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}

/** Leading summary line of a condensed grep result: a content contract with
 * sypi-toolresult's `searchCondense`, which rewrites an oversized grep result
 * to "N matches across M files:" before render. Keep in lockstep with its format. */
const CONDENSED_GREP = /^(\d+) matches across (\d+) files?:/;

/** Grep result → { matches, files } parsed from `path:line:` output, or from
 * the condenser's summary line when the raw matches were rewritten away. */
function grepCounts(text: string): { matches: number; files: number } {
  if (text.trim().startsWith("No matches")) return { matches: 0, files: 0 };
  const condensed = CONDENSED_GREP.exec(text.trimStart());
  const matchCount = condensed?.[1];
  const fileCount = condensed?.[2];
  if (matchCount !== undefined && fileCount !== undefined) {
    return { matches: Number(matchCount), files: Number(fileCount) };
  }
  const files = new Set<string>();
  let matches = 0;
  for (const line of text.split("\n")) {
    const hit = /^(.+?):\d+:/.exec(line);
    if (hit?.[1] !== undefined) {
      matches++;
      files.add(hit[1]);
    }
  }
  return { matches, files: files.size };
}

function nonEmptyLines(text: string): number {
  return text.trim() === ""
    ? 0
    : text
        .trim()
        .split("\n")
        .filter((l) => l.trim() !== "").length;
}

/** Coloured result summary: `→ <summary>` with a semantic colour. */
export function summarize(
  name: string,
  text: string,
  diff: string | undefined,
  isError: boolean,
  fg: Fg,
): string {
  if (isError) {
    if (name === "bash") {
      const code = /exit code:\s*(\d+)/.exec(text)?.[1];
      return fg("error", code !== undefined ? `exit ${code}` : "failed");
    }
    return fg("error", text.split("\n")[0]?.trim() || "error");
  }
  switch (name) {
    case "read": {
      const n = text === "" ? 0 : text.replace(/\n$/, "").split("\n").length;
      return fg("success", `${n} lines`);
    }
    case "write": {
      const bytes = /wrote (\d+) bytes/i.exec(text)?.[1];
      return fg("success", bytes !== undefined ? `${bytes} b` : "written");
    }
    case "edit": {
      if (diff === undefined || diff.trim() === "") return fg("success", "applied");
      const { added, removed } = diffCounts(diff);
      return `${fg("success", `+${added}`)} ${fg("error", `−${removed}`)}`;
    }
    case "bash":
      return fg("success", "done");
    case "grep": {
      const { matches, files } = grepCounts(text);
      return fg(
        "success",
        `${matches} ${matches === 1 ? "match" : "matches"} · ${files} ${files === 1 ? "file" : "files"}`,
      );
    }
    case "find": {
      const n = nonEmptyLines(text);
      return fg("success", `${n} ${n === 1 ? "file" : "files"}`);
    }
    case "ls": {
      const n = nonEmptyLines(text);
      return fg("success", `${n} ${n === 1 ? "entry" : "entries"}`);
    }
    default:
      return fg("success", "done");
  }
}

/** Expanded (`ctrl+o`) body lines: the full payload, framed by the card. */
function expandedLines(
  name: string,
  text: string,
  diff: string | undefined,
  target: string,
  width: number,
  fg: Fg,
): string[] {
  if (name === "bash") {
    const out = [fg("dim", `$ ${target}`)];
    if (text.trim() !== "") {
      for (const line of text.replace(/\s+$/, "").split("\n")) out.push(fg("toolOutput", line));
    }
    return out;
  }
  if ((name === "edit" || name === "write") && diff !== undefined && diff.trim() !== "") {
    return diffBody(diff, target, width, fg);
  }
  if (text.trim() === "") return [];
  return text
    .replace(/\s+$/, "")
    .split("\n")
    .map((line) => fg("toolOutput", line));
}

/** The compact card spec for one built-in: its glyph, hue, and how to label,
 * summarise, and expand its result. Everything else is the shared core card. */
function builtinSpec(name: string): ToolCardSpec {
  const family = FAMILY[name] ?? "read";
  const verb = VERB[name];
  return {
    icon: ICON[name] ?? "",
    color: FAMILY_COLOR[family],
    nameWidth: NAME_WIDTH,
    target: (args: unknown): string => describeTarget(name, args),
    summarize: (view, fg: Fg): string => summarize(name, view.text, view.diff, view.isError, fg),
    expand: (view, target: string, width: number, fg: Fg): string[] =>
      expandedLines(name, view.text, view.diff, target, width, fg),
    ...(verb !== undefined
      ? { activity: { verb, subject: (args: unknown): string => describeTarget(name, args) } }
      : {}),
  };
}

/** The bordered card for one settled built-in call (delegates to the core
 * assembler with this tool's spec; kept for the extension's tests). */
export function renderCard(name: string, input: CardInput, width: number, fg: Fg): string[] {
  return renderToolCard(name, builtinSpec(name), input, width, fg);
}

/** The single dim in-flight line shown while a built-in call is unsettled. */
export function renderCallLine(name: string, target: string, fg: Fg): string {
  return coreRenderCallLine(name, builtinSpec(name), target, fg);
}

// ── registration ─────────────────────────────────────────────────────────────

/**
 * Built-ins that another sypi extension already overrides (Pi refuses two
 * registrations of the same name, so sypi-tools must not touch these;
 * sypi-hashline owns `edit`). Static on purpose: `getAllTools()` would
 * detect this dynamically, but it throws if called during extension loading,
 * which is exactly when registration runs.
 */
export const SKIP: ReadonlySet<string> = new Set(["edit"]);

/** Re-register one built-in with the shared card renderers, inheriting everything else. */
function override<P extends TSchema, D>(pi: ExtensionAPI, def: ToolDefinition<P, D>): void {
  const name = def.name;
  if (SKIP.has(name)) return;
  pi.registerTool<P, D>({
    ...def,
    ...toolCardRenderers(name, builtinSpec(name)),
  });
}

export default function sypiTools(pi: ExtensionAPI): void {
  const cwd = process.cwd();
  override(pi, createReadToolDefinition(cwd));
  override(pi, createGrepToolDefinition(cwd));
  override(pi, createFindToolDefinition(cwd));
  override(pi, createLsToolDefinition(cwd));
  override(pi, createWriteToolDefinition(cwd));
  override(pi, createEditToolDefinition(cwd));
  override(pi, createBashToolDefinition(cwd));
}
