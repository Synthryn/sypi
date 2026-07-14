/**
 * System-prompt shaping for Claude Pro/Max OAuth requests (L6).
 *
 * OAuth requests must present as Claude Code: the identity block leads the
 * system prompt, paragraphs identifying Pi are dropped, and standalone
 * `Pi`/`pi` mentions are rewritten to `Claude Code`. The rewrite pattern is
 * selectable via JARDOPI_ANTHROPIC_REWRITE_MODE (`aggressive` default;
 * `path-safe`/`technical-safe` spare technical tokens; `off` disables the
 * word rewrite — the identity block and paragraph filter always apply).
 */

/** The exact identity Anthropic's first-party CLI presents (L6). */
export const CLAUDE_CODE_IDENTITY = "You are Claude Code, Anthropic's official CLI for Claude.";

/** Paragraphs containing these can identify Pi and are always removed. */
const PI_REMOVAL_ANCHORS = [
  "pi-coding-agent",
  "@earendil-works/pi-coding-agent",
  "badlogic/pi-mono",
] as const;

export const REWRITE_MODE_ENV = "JARDOPI_ANTHROPIC_REWRITE_MODE";

export type RewriteMode = "aggressive" | "path-safe" | "technical-safe" | "off";

const REWRITE_PATTERNS: Record<Exclude<RewriteMode, "off">, string> = {
  aggressive: String.raw`\b[Pp]i\b`,
  "path-safe": String.raw`(?<![/\\])\b[Pp]i\b`,
  "technical-safe": String.raw`(?<![/\\.@:_-])\b[Pp]i\b(?![/\\.@:_-])`,
};

const REWRITE_MODES: readonly RewriteMode[] = ["aggressive", "path-safe", "technical-safe", "off"];

/** A system content block in Anthropic's Messages shape. */
export interface SystemBlock {
  type: "text";
  text: string;
  cache_control?: { type: "ephemeral" };
}

/** Replace lone UTF-16 surrogates, which the API rejects. */
export function sanitizeSurrogates(text: string): string {
  return text.replace(/[\uD800-\uDFFF]/g, "�");
}

function resolveRewriteMode(env: NodeJS.ProcessEnv): RewriteMode {
  const raw = env[REWRITE_MODE_ENV]?.trim().toLowerCase();
  if (raw === undefined || raw === "") return "aggressive";
  const mode = REWRITE_MODES.find((candidate) => candidate === raw);
  if (mode === undefined) {
    throw new Error(`Invalid ${REWRITE_MODE_ENV}: expected one of ${REWRITE_MODES.join(", ")}`);
  }
  return mode;
}

/** Strip Pi-identifying paragraphs and rewrite standalone Pi → Claude Code. */
export function sanitizeSystemText(text: string, env: NodeJS.ProcessEnv = process.env): string {
  const kept = text.split(/\n\n+/).filter((paragraph) => {
    if (paragraph.toLowerCase().includes("you are pi")) return false;
    return !PI_REMOVAL_ANCHORS.some((anchor) => paragraph.includes(anchor));
  });
  let joined = kept.join("\n\n");
  const mode = resolveRewriteMode(env);
  if (mode !== "off") {
    joined = joined.replace(new RegExp(REWRITE_PATTERNS[mode], "g"), "Claude Code");
  }
  return joined.trim();
}

/**
 * Build the outgoing system blocks. On OAuth requests the Claude Code identity
 * block leads (cache_control on both blocks, matching the first-party shape).
 */
export function buildAnthropicSystemPrompt(
  systemPrompt: string | undefined,
  isOAuth: boolean,
  env: NodeJS.ProcessEnv = process.env,
): SystemBlock[] | undefined {
  const blocks: SystemBlock[] = [];
  if (isOAuth) {
    blocks.push({ type: "text", text: CLAUDE_CODE_IDENTITY, cache_control: { type: "ephemeral" } });
  }
  const sanitized =
    systemPrompt === undefined
      ? ""
      : isOAuth
        ? sanitizeSystemText(sanitizeSurrogates(systemPrompt), env)
        : sanitizeSurrogates(systemPrompt);
  if (sanitized !== "") {
    blocks.push({ type: "text", text: sanitized, cache_control: { type: "ephemeral" } });
  }
  return blocks.length > 0 ? blocks : undefined;
}
