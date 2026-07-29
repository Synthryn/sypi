/**
 * System-prompt shaping for Claude Pro/Max OAuth requests: OAuth traffic
 * must present as Claude Code, so the identity block leads, Pi-identifying
 * paragraphs are dropped, and standalone `Pi`/`pi` mentions are rewritten per
 * `profile.anthropic.rewriteMode` (env-overridable via
 * SYPI_ANTHROPIC_REWRITE_MODE; an invalid value warns once and falls back).
 */

import {
  activeProfile,
  readExtConfig,
  readProfile,
  type ConfigCoercer,
  type ReadExtConfigOptions,
} from "../../core/profile.ts";

/**
 * The three identity blocks Anthropic's first-party CLI holds, and the run
 * state it selects between them with. Transcribed from the installed client's
 * own selector, which short-circuits to the interactive block on a vertex
 * backend, otherwise returns the SDK block when non-interactive (the appended
 * variant when a system prompt was appended), and the interactive block
 * otherwise.
 *
 * LOAD-BEARING WIRE LITERALS, sent verbatim as the leading system block. The
 * appended variant differs from the interactive one only in replacing the
 * final period; never edit, re-punctuate, or collapse them into one.
 */
export const CLAUDE_CODE_IDENTITY = "You are Claude Code, Anthropic's official CLI for Claude.";
export const CLAUDE_CODE_IDENTITY_SDK_APPENDED =
  "You are Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK.";
export const CLAUDE_AGENT_IDENTITY =
  "You are a Claude agent, built on Anthropic's Claude Agent SDK.";

/** What the identity selector needs to know about the current run. */
export interface IdentityRunState {
  /** No human is reachable this turn (the host's `print` and `json` modes). */
  nonInteractive: boolean;
  /** Text was appended to the system prompt rather than replacing it. */
  hasAppendSystemPrompt: boolean;
}

/**
 * Interactive with nothing appended: the variant every request carried before
 * the selector existed, and the one the first-party client itself passes for
 * queries raised outside its agent loop. Also the resting state when no turn
 * has been observed yet.
 */
const DEFAULT_RUN_STATE: IdentityRunState = { nonInteractive: false, hasAppendSystemPrompt: false };

let runState: IdentityRunState = DEFAULT_RUN_STATE;

/**
 * Record the run state for subsequent requests. Session-scoped and in memory
 * only; the request path has no host context of its own, so `index.ts` reads
 * it off the turn event and hands it over here.
 */
export function setIdentityRunState(state: IdentityRunState): void {
  runState = state;
}

/** Reset to the interactive default (session teardown, and tests). */
export function resetIdentityRunState(): void {
  runState = DEFAULT_RUN_STATE;
}

/**
 * The identity block for a given run state.
 *
 * The first-party selector's vertex short-circuit is deliberately absent: it
 * fires only when the user points the official client at Google Vertex, which
 * cannot coexist with a Claude subscription token against api.anthropic.com.
 * That branch is unreachable on this path, so reproducing it would add a
 * condition that can never be true rather than matching behaviour.
 */
export function selectIdentityBlock(state: IdentityRunState = runState): string {
  if (!state.nonInteractive) return CLAUDE_CODE_IDENTITY;
  return state.hasAppendSystemPrompt ? CLAUDE_CODE_IDENTITY_SDK_APPENDED : CLAUDE_AGENT_IDENTITY;
}

/**
 * Paragraphs containing these can identify Pi and are always removed.
 * LOAD-BEARING WIRE LITERALS: they are the filter itself, not a reference to
 * one — editing any of them reopens the leak it closes.
 */
const PI_REMOVAL_ANCHORS = [
  "pi-coding-agent",
  "@synthryn/sypi-coding-agent",
  "badlogic/pi-mono",
] as const;

/** Legacy env override, folded into `profile.anthropic.rewriteMode`. */
export const REWRITE_MODE_ENV = "SYPI_ANTHROPIC_REWRITE_MODE";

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
  /** Warn sink for a rejected value. Wire to `ctx.ui.notify(msg, "warning")`; omit where there's no UI (e.g. the request path). */
  onBadKey?: (message: string, key: string) => void;
}

/**
 * Resolve the URL-rewrite mode: `profile.anthropic.rewriteMode`, overridable
 * by the SYPI_ANTHROPIC_REWRITE_MODE env var. A mistyped value from either
 * source warns once and falls back to {@link DEFAULT_REWRITE_MODE}.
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

/** The `anthropic` config block of the active profile (defensive read). */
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
    blocks.push({
      type: "text",
      text: selectIdentityBlock(),
      cache_control: { type: "ephemeral" },
    });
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
