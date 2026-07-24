/**
 * jardopi-prompt — system prompt assembly, per-model presets, rules injection
 * (L4).
 *
 * before_agent_start: append the jardopi base block (identity, intent gate,
 * exploration/verification discipline, and the forced caveman-ultra style
 * from core) plus the active model-family preset.
 * context: inject nearest-first project rules files (AGENTS.md default, plus
 * CLAUDE.md/GEMINI.md/CODEX.md and .cursor rules) so they ride in as a user
 * message, deduped per session.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, parse, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { activeProfile, CAVEMAN_ULTRA, dumpPrompt, readProfile } from "../../core/index.ts";

/**
 * Prompt fragments, layered per turn:
 *
 *   BASE_PROMPT     unconditional — identity/discipline shapes every model.
 *   CAVEMAN_ULTRA   unconditional — L4, forced style, never a toggle.
 *   PRESETS         model-gated — one small block, matched by model-id regex.
 *
 * This text governs ALL agent behavior, so wording stays conservative and terse.
 */
// One rule per line, rendered as a bullet list under a single `jardopi:` label
// to match the host prompt's own flat styling. No identity line — the host's
// opening sentence already says what the agent is.
const BASE_RULES = [
  "Intent: state assumptions when uncertain; surface tradeoffs instead of silently picking; make the simplest change that satisfies the request.",
  "Explore: locate before editing; prefer project search/edit tools over ad-hoc shell; read the slice the task needs, not whole files.",
  "Batch: independent reads and searches go in one call; dependent calls wait on input.",
  "Verify: define done as a check you can run; loop until it passes; report failures verbatim.",
  "Policy: never write agent state into the user's repo; confirm irreversible or outward-facing actions.",
];

// Minimal standing guidance to prevent observed flail patterns. Appended, not
// a replacement for the host's own default prompt — profile-toggleable via
// `promptGuidelines` (default on).
const PROMPT_GUIDELINES = `jardopi guidelines:
- surveying multiple dirs/repos: one batched command per sweep, never serial per-dir ls/cat
- after an edit, trust the edit receipt: re-read only what the receipt says changed
- cosmetic-only issues (blank lines, spacing): fix once or leave, never loop`;

// Model families answer differently, so each gets one extra rule. It rides in
// as a plain rule beside the rest — never a named "preset", which would imply a
// selectable setting; the family is derived from the model id and nothing else.
const PRESETS: Array<{ match: RegExp; rule: string }> = [
  {
    match: /opus|sonnet|claude/i,
    rule: "Take more autonomy: plan briefly, then execute end-to-end before checking in.",
  },
  { match: /deepseek/i, rule: "Be terser still; prefer code over prose; minimal narration." },
  { match: /kimi|moonshot/i, rule: "Work in structured steps; verify each before moving on." },
  { match: /gpt|codex|o[0-9]/i, rule: "Use apply_patch-style edits; keep diffs tight." },
];

/** The extra rule for a model family, or undefined when none matches. */
export function presetFor(modelId: string): string | undefined {
  return PRESETS.find((entry) => entry.match.test(modelId))?.rule;
}

/** The `jardopi:` rule block: the standing rules plus the model-family rule. */
function jardopiRules(modelId: string): string {
  const rules = [...BASE_RULES];
  const familyRule = presetFor(modelId);
  if (familyRule !== undefined) rules.push(familyRule);
  return `jardopi:\n${rules.map((rule) => `- ${rule}`).join("\n")}`;
}

// AGENTS.md is the cross-tool default; CLAUDE.md / GEMINI.md / CODEX.md are the
// per-vendor instruction files, merged in when present. Order = per-directory
// injection order (AGENTS.md first); missing ones are skipped, never an error.
const RULES_FILENAMES = ["AGENTS.md", "CLAUDE.md", "GEMINI.md", "CODEX.md"];
const RULES_SUBPATHS = [join(".cursor", "rules"), join(".claude", "rules")];
const RULES_DIR_EXTS = new Set([".md", ".mdc"]);

function readRulesDir(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return []; // unreadable directory — skip it, don't abort the walk
  }
  return names
    .filter((name) => RULES_DIR_EXTS.has(extname(name).toLowerCase()))
    .toSorted()
    .map((name) => join(dir, name));
}

/**
 * Collect rules files from cwd up to filesystem root, nearest last. A rules
 * subpath that resolves to a directory (e.g. `.cursor/rules/`) expands to the
 * sorted `*.md`/`*.mdc` files inside it, since reading it directly hits EISDIR.
 */
export function collectRulesFiles(cwd: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const push = (path: string): void => {
    if (seen.has(path)) return;
    let isDir: boolean;
    try {
      isDir = statSync(path).isDirectory();
    } catch {
      return; // missing or unreadable — skip
    }
    if (isDir) {
      for (const child of readRulesDir(path)) push(child);
      return;
    }
    seen.add(path);
    found.push(path);
  };
  // Walk root→cwd so nearer files land later (they win on read order).
  const root = parse(cwd).root;
  const chain: string[] = [];
  let dir = cwd;
  for (;;) {
    chain.push(dir);
    if (dir === root) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  for (const d of chain.toReversed()) {
    for (const name of RULES_FILENAMES) push(join(d, name));
    for (const sub of RULES_SUBPATHS) push(join(d, sub));
  }
  return found;
}

export function buildSystemPrompt(
  current: string,
  modelId: string,
  guidelinesEnabled = true,
): string {
  return [
    current,
    jardopiRules(modelId),
    CAVEMAN_ULTRA,
    guidelinesEnabled ? PROMPT_GUIDELINES : undefined,
  ]
    .filter((part) => part !== undefined && part !== "")
    .join("\n\n");
}

const RULES_MARKER = "<rules source=";

/** Does a message already carry the injected rules block? Content is string | parts. */
function containsMarker(content: unknown): boolean {
  if (typeof content === "string") return content.includes(RULES_MARKER);
  if (Array.isArray(content)) {
    return content.some(
      (part) =>
        typeof part === "object" &&
        part !== null &&
        "text" in part &&
        typeof (part as { text: unknown }).text === "string" &&
        (part as { text: string }).text.includes(RULES_MARKER),
    );
  }
  return false;
}

/**
 * Context files the host already inlined into the system prompt, by absolute
 * path. Pi loads the FIRST of AGENTS.md/CLAUDE.md per directory on its own and
 * wraps it in `<project_context>`, so injecting the same path again as a user
 * message ships those bytes twice. `systemPromptOptions` is inspection-only —
 * mutating it does nothing — but reading it is exactly what it is documented
 * for, and it names what Pi loaded without re-deriving Pi's own walk.
 */
export function hostContextPaths(options: unknown): Set<string> {
  const files = (options as { contextFiles?: unknown } | undefined)?.contextFiles;
  if (!Array.isArray(files)) return new Set(); // absent on older hosts — fail open
  const paths = new Set<string>();
  for (const file of files) {
    const path = (file as { path?: unknown } | undefined)?.path;
    if (typeof path === "string" && path !== "") paths.add(resolve(path));
  }
  return paths;
}

export default function (pi: ExtensionAPI): void {
  // Captured in before_agent_start, read by the context hook. That order holds:
  // before_agent_start fires when the turn is submitted, the context hook is the
  // agent's transformContext, run just before the provider request. Empty until
  // the first turn, which only means the first injection dedups nothing.
  let hostLoaded = new Set<string>();

  pi.on("before_agent_start", async (event, ctx) => {
    const model = ctx.model;
    const modelId =
      typeof model === "object" && model !== null && "id" in model ? String(model.id) : "";
    const current = typeof event.systemPrompt === "string" ? event.systemPrompt : "";
    // Defensive: readProfile fails safe to undefined (missing file, bad JSON,
    // schema mismatch) — guidelines default on, off only when set to false.
    const guidelinesEnabled = readProfile(activeProfile(ctx.cwd))?.promptGuidelines !== false;
    hostLoaded = hostContextPaths(event.systemPromptOptions);
    const composed = buildSystemPrompt(current, modelId, guidelinesEnabled);
    // Env-gated debug dump of the composed prompt (no-op when unset).
    dumpPrompt(`before_agent_start model=${modelId || "unknown"}`, composed);
    return { systemPrompt: composed };
  });

  pi.on("context", async (event, ctx) => {
    // Anything Pi already inlined into the system prompt is dropped here — the
    // host takes only ONE file per directory, so the rest (CLAUDE.md beside an
    // AGENTS.md, GEMINI.md, .cursor/rules) still ride in through this hook.
    const files = collectRulesFiles(ctx.cwd).filter((file) => !hostLoaded.has(resolve(file)));
    if (files.length === 0) return undefined;
    const blocks: string[] = [];
    const seenContent = new Set<string>();
    for (const file of files) {
      try {
        const body = readFileSync(file, "utf8").trim();
        if (body === "") continue;
        // Content-equality dedup on top of the per-path dedup: a repo that keeps
        // AGENTS.md as an exact mirror of CLAUDE.md would inject the same bytes
        // twice. Key on the normalized body (line endings folded to LF so a
        // CRLF/LF checkout difference still reads as a true duplicate) and keep
        // only the first occurrence — nearest-last order of the survivors holds.
        const key = body.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
        if (seenContent.has(key)) continue;
        seenContent.add(key);
        blocks.push(`<rules source="${file}">\n${body}\n</rules>`);
      } catch (error) {
        // one unreadable file skips with a diagnostic — never aborts injection
        const detail = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`prompt: skipped unreadable rules file ${file} — ${detail}`, "warning");
      }
    }
    if (blocks.length === 0) return undefined;
    const alreadyInjected = event.messages.some(
      (message) => "content" in message && containsMarker(message.content),
    );
    if (alreadyInjected) return undefined;

    return {
      messages: [
        {
          role: "user",
          content: `Project rules (nearest last):\n\n${blocks.join("\n\n")}`,
          timestamp: Date.now(),
        },
        ...event.messages,
      ],
    };
  });
}
