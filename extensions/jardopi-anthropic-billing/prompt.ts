/**
 * System-prompt shaping for Claude Pro/Max OAuth requests (L6).
 *
 * OAuth requests must present as Claude Code: the identity block leads the
 * system prompt, paragraphs identifying Pi are dropped, and standalone
 * `Pi`/`pi` mentions are rewritten to `Claude Code`. The rewrite pattern is
 * selectable via `profile.anthropic.rewriteMode` (`aggressive` default;
 * `path-safe`/`technical-safe` spare technical tokens; `off` disables the
 * word rewrite — the identity block and paragraph filter always apply). The
 * JARDOPI_ANTHROPIC_REWRITE_MODE env var overrides the profile when set; an
 * invalid value from either source warns the user once and falls back (T-271).
 */

import {
  activeProfile,
  readExtConfig,
  readProfile,
  type ConfigCoercer,
  type ReadExtConfigOptions,
} from "../../core/index.ts";

/** The exact identity Anthropic's first-party CLI presents (L6). */
export const CLAUDE_CODE_IDENTITY = "You are Claude Code, Anthropic's official CLI for Claude.";

/** Paragraphs containing these can identify Pi and are always removed. */
const PI_REMOVAL_ANCHORS = [
  "pi-coding-agent",
  "@earendil-works/pi-coding-agent",
  "badlogic/pi-mono",
] as const;

/** Legacy env override, folded into `profile.anthropic.rewriteMode` (T-271). */
export const REWRITE_MODE_ENV = "JARDOPI_ANTHROPIC_REWRITE_MODE";

export type RewriteMode = "aggressive" | "path-safe" | "technical-safe" | "off";

/** The rewrite mode used when neither profile nor env selects a valid one. */
export const DEFAULT_REWRITE_MODE: RewriteMode = "aggressive";

/** Profile block name; also the warn scope so a mistyped key names `anthropic.…`. */
const CONFIG_SCOPE = "anthropic";

const REWRITE_PATTERNS: Record<Exclude<RewriteMode, "off">, string> = {
  aggressive: String.raw`\b[Pp]i\b`,
  "path-safe": String.raw`(?<![/\\])\b[Pp]i\b`,
  "technical-safe": String.raw`(?<![/\\.@:_-])\b[Pp]i\b(?![/\\.@:_-])`,
};

const REWRITE_MODES: readonly RewriteMode[] = ["aggressive", "path-safe", "technical-safe", "off"];

/** Accept an enum member (case/whitespace lenient), else reject → default + warn. */
const coerceRewriteMode: ConfigCoercer<RewriteMode> = (raw) => {
  if (typeof raw !== "string") return undefined;
  const normalized = raw.trim().toLowerCase();
  return REWRITE_MODES.find((candidate) => candidate === normalized);
};

/** Env-override keys already warned about this session (one notice per key). */
const warnedRewriteEnv = new Set<string>();

/** Drop the once-per-session env-warn dedupe (tests). */
export function resetRewriteModeEnvWarning(): void {
  warnedRewriteEnv.clear();
}

/** Inputs for {@link resolveRewriteMode}. */
export interface ResolveRewriteModeOptions {
  /** The `anthropic` profile block (read defensively; never trusted blindly). */
  block: unknown;
  /** Env-override source; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /**
   * Warn sink for a rejected value (bad profile value or bad env override).
   * Wire to `ctx.ui.notify(message, "warning")`. Omitted → no warning surfaces
   * (e.g. the request path, which has no UI context).
   */
  onBadKey?: (message: string, key: string) => void;
}

/**
 * Resolve the URL-rewrite mode (T-271). `profile.anthropic.rewriteMode` is the
 * base — read defensively, so a mistyped value warns once and falls back to
 * {@link DEFAULT_REWRITE_MODE}. The JARDOPI_ANTHROPIC_REWRITE_MODE env var
 * overrides the profile when set; a bad override warns once and is ignored (the
 * profile-resolved value stands).
 */
export function resolveRewriteMode(options: ResolveRewriteModeOptions): RewriteMode {
  const env = options.env ?? process.env;
  const readOptions: ReadExtConfigOptions = { scope: CONFIG_SCOPE };
  if (options.onBadKey !== undefined) readOptions.onBadKey = options.onBadKey;
  const { rewriteMode } = readExtConfig<{ rewriteMode: RewriteMode }>(
    options.block,
    { rewriteMode: coerceRewriteMode },
    { rewriteMode: DEFAULT_REWRITE_MODE },
    readOptions,
  );

  const rawEnv = env[REWRITE_MODE_ENV]?.trim().toLowerCase();
  if (rawEnv === undefined || rawEnv === "") return rewriteMode;
  const override = coerceRewriteMode(rawEnv);
  if (override !== undefined) return override;

  // Env is set but not a valid enum member: warn once, keep the profile value.
  if (options.onBadKey !== undefined && !warnedRewriteEnv.has(REWRITE_MODE_ENV)) {
    warnedRewriteEnv.add(REWRITE_MODE_ENV);
    options.onBadKey(
      `env ${REWRITE_MODE_ENV} is invalid (got ${JSON.stringify(rawEnv)}) — using "${rewriteMode}"`,
      REWRITE_MODE_ENV,
    );
  }
  return rewriteMode;
}

/** The `anthropic` config block of the active profile (defensive read, T-271). */
export function anthropicConfigBlock(): unknown {
  const profile = readProfile(activeProfile());
  if (profile === undefined) return undefined;
  return (profile as unknown as Record<string, unknown>)[CONFIG_SCOPE];
}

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

/** Strip Pi-identifying paragraphs and rewrite standalone Pi → Claude Code. */
export function sanitizeSystemText(text: string, mode: RewriteMode = DEFAULT_REWRITE_MODE): string {
  const kept = text.split(/\n\n+/).filter((paragraph) => {
    if (paragraph.toLowerCase().includes("you are pi")) return false;
    return !PI_REMOVAL_ANCHORS.some((anchor) => paragraph.includes(anchor));
  });
  let joined = kept.join("\n\n");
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
  mode: RewriteMode = DEFAULT_REWRITE_MODE,
): SystemBlock[] | undefined {
  const blocks: SystemBlock[] = [];
  if (isOAuth) {
    blocks.push({ type: "text", text: CLAUDE_CODE_IDENTITY, cache_control: { type: "ephemeral" } });
  }
  const sanitized =
    systemPrompt === undefined
      ? ""
      : isOAuth
        ? sanitizeSystemText(sanitizeSurrogates(systemPrompt), mode)
        : sanitizeSurrogates(systemPrompt);
  if (sanitized !== "") {
    blocks.push({ type: "text", text: sanitized, cache_control: { type: "ephemeral" } });
  }
  return blocks.length > 0 ? blocks : undefined;
}
