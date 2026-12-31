import { TOOL_NAMES } from "../../config/domains/prompt-knobs.ts";
import type { StarterOffer } from "../../runtime/grants.ts";
import { fill } from "../../text/template.ts";

type Selector = StarterOffer["selectors"][number];

/** The permissions step's three plain lines, each a list of tools or commands. */
export interface PermissionLines {
  /** What runs without a question: the allowed selectors, plus tools that touch nothing. */
  readonly free: readonly string[];
  /** What is offered but still asks every time. */
  readonly asks: readonly string[];
  /** Tools switched off: never offered, so never run. */
  readonly never: readonly string[];
}

/** The words the lines are built from: `{tools} in {path}`, `{tools} elsewhere`, "other commands". */
export interface LineWords {
  readonly inPath: string;
  readonly elsewhere: string;
  readonly otherCommands: string;
}

const READ_TOOLS = ["read", "search", "workspace_search", "glob"];
const CHANGE_TOOLS = ["edit", "write"];
/** Tools that only keep the agent's own notes or wait on a command it already ran. */
const INERT_TOOLS = ["todo", "wait"];

/** `src/**` reads as `src/`; everything (`**`) has no path at all. */
const shown = (path: string): string => path.replace(/\*\*$/u, "");

/**
 * What the starter's selectors let run without asking, given the tools switched on. A file selector
 * over part of the workspace splits its tools in two: free inside that path, asking elsewhere.
 */
export function permissionLines(
  selectors: readonly Selector[],
  on: readonly string[],
  words: LineWords,
): PermissionLines {
  const free: string[] = [];
  const asks: string[] = [];
  const files = (tools: readonly string[], operation: "read" | "edit"): void => {
    const offered = tools.filter((tool) => on.includes(tool));
    if (offered.length === 0) return;
    const list = offered.join(", ");
    const paths = selectors.flatMap((s) =>
      s.family === "file" &&
      s.operations.some((op) => (operation === "read" ? op === "read" : op !== "read"))
        ? [shown(s.resource.path)]
        : [],
    );
    if (paths.includes("")) return void free.push(list);
    for (const path of paths) free.push(fill(words.inPath, { tools: list, path }));
    asks.push(paths.length === 0 ? list : fill(words.elsewhere, { tools: list }));
  };
  files(READ_TOOLS, "read");
  files(CHANGE_TOOLS, "edit");
  if (on.includes("command")) {
    const programs = selectors.flatMap((s) => (s.family === "command" ? [s.executable] : []));
    free.push(...programs);
    asks.push(programs.length === 0 ? "command" : words.otherCommands);
  }
  for (const s of selectors) {
    if (s.family === "plugin") free.push(`${s.packageId} ${s.capability}`);
    else if (s.family === "mcp") free.push(`${s.serverIdentity} ${s.tool}`);
  }
  free.push(...INERT_TOOLS.filter((tool) => on.includes(tool)));
  return { free, asks, never: TOOL_NAMES.filter((tool) => !on.includes(tool)) };
}

/** A row of the permissions step: a preset, the sandbox switch, the folder question, the "Customize" switch, or a tool under it. */
export type PermRow =
  | { readonly kind: "preset"; readonly starter: StarterOffer["starter"] }
  | { readonly kind: "sandbox" }
  | { readonly kind: "trust" }
  | { readonly kind: "customize" }
  | { readonly kind: "tool"; readonly tool: string };

/** The presets are offered once a starter made a profile (and until one is allowed); tools only while customizing. */
export function permRows(
  starters: readonly string[],
  offered: boolean,
  customize: boolean,
): readonly PermRow[] {
  const presets = offered
    ? starters.flatMap((starter): PermRow[] =>
        starter === "none" ? [] : [{ kind: "preset", starter: starter as StarterOffer["starter"] }],
      )
    : [];
  const tools = customize ? TOOL_NAMES.map((tool): PermRow => ({ kind: "tool", tool })) : [];
  return [...presets, { kind: "sandbox" }, { kind: "trust" }, { kind: "customize" }, ...tools];
}
