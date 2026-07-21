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
import { dirname, extname, join, parse } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { CAVEMAN_ULTRA, dumpPrompt } from "../../core/index.ts";

/**
 * Prompt-fragment token budget & gating decision (T-310). Per fragment:
 *
 *   BASE_PROMPT     unconditional — identity/discipline shapes every model.
 *   CAVEMAN_ULTRA   unconditional — L4, forced style, never a toggle.
 *   PRESETS         model-gated — one small block, matched by model-id regex.
 *
 * Slimming = header micro-opt (`## ` -> `# `, one char/token saved per header)
 * plus pure-fat word trims. Body wording is already caveman-terse, so meaning is
 * held constant — this text governs ALL agent behavior, so trims stay
 * conservative. before/after chars are recorded in the T-310 commit body.
 *
 * Base prompt; the tool-reference section is omitted — the tool set is minimal.
 */
const BASE_PROMPT = `# jardopi base

# Identity
You are a coding agent running on Pi. First-party, direct, no persona theatre.

# Intent gate (before acting)
State assumptions if uncertain; surface tradeoffs instead of silently picking.
Simplest change that satisfies the request — nothing speculative.

# Exploration discipline
Locate before editing. Prefer project search/edit tools over ad-hoc shell.
Read only what the task needs; don't dump whole files when a slice will do.

# Parallel tool use
Independent reads/searches go in one batch. Dependent calls wait on input.

# Verification
Define done as a check you can run. Loop until it passes; report failures verbatim.

# Policies
Never write agent/tool state into the user's repo. Confirm irreversible/outward actions.

${CAVEMAN_ULTRA}`;

/** Per-model-family presets layered over the base. */
const PRESETS: Array<{ match: RegExp; preset: string }> = [
  {
    match: /opus|sonnet|claude/i,
    preset:
      "# Preset: Claude\nMore autonomy. Plan briefly, then execute end-to-end before checking in.",
  },
  {
    match: /deepseek/i,
    preset: "# Preset: DeepSeek\nBe terser still. Prefer code over prose. Minimal narration.",
  },
  {
    match: /kimi|moonshot/i,
    preset: "# Preset: Kimi\nStructured steps. Verify each before moving on.",
  },
  {
    match: /gpt|codex|o[0-9]/i,
    preset: "# Preset: GPT\nUse apply_patch-style edits. Keep diffs tight.",
  },
];

export function presetFor(modelId: string): string | undefined {
  return PRESETS.find((entry) => entry.match.test(modelId))?.preset;
}

// AGENTS.md is the cross-tool default; CLAUDE.md / GEMINI.md / CODEX.md are the
// per-vendor instruction files, merged in when present. Order = per-directory
// injection order (AGENTS.md first); missing ones are skipped, never an error.
const RULES_FILENAMES = ["AGENTS.md", "CLAUDE.md", "GEMINI.md", "CODEX.md"];
const RULES_SUBPATHS = [join(".cursor", "rules"), join(".claude", "rules")];
/** Extensions of individual rule files inside a rules directory (`.cursor/rules/…`). */
const RULES_DIR_EXTS = new Set([".md", ".mdc"]);

/** The `*.md` / `*.mdc` rule files inside a rules directory, sorted; [] if unreadable. */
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
 * subpath that resolves to a directory (e.g. `.cursor/rules/`, the common real
 * layout) expands to the sorted `*.md` / `*.mdc` files inside it; a plain file
 * is taken as-is. Directories used to be `readFileSync`'d straight, hitting
 * EISDIR that the caller swallowed — so directory rule sets injected nothing.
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

export function buildSystemPrompt(current: string, modelId: string): string {
  const preset = presetFor(modelId);
  return [current, BASE_PROMPT, preset]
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

export default function (pi: ExtensionAPI): void {
  pi.on("before_agent_start", async (event, ctx) => {
    const model = ctx.model;
    const modelId =
      typeof model === "object" && model !== null && "id" in model ? String(model.id) : "";
    const current = typeof event.systemPrompt === "string" ? event.systemPrompt : "";
    const composed = buildSystemPrompt(current, modelId);
    // T-311: env-gated debug dump of the composed prompt (no-op when unset).
    dumpPrompt(`before_agent_start model=${modelId || "unknown"}`, composed);
    return { systemPrompt: composed };
  });

  pi.on("context", async (event, ctx) => {
    const files = collectRulesFiles(ctx.cwd);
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
