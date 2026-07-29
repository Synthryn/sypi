/**
 * Every first-party identity this project presents, and how to find out what
 * the real client presents. Entries import the shipped literals rather than
 * restating them, so a registry entry cannot drift from the code it watches.
 *
 * A field either names an installed-client probe or states why no client can be
 * read. That pairing is what keeps an entry from being quietly unchecked: the
 * suite asserts one of the two is always present, and the report prints the
 * reason on every field the machine could not confirm.
 */
import { join } from "node:path";
import {
  CLAUDE_CODE_VERSION_FALLBACK,
  CLIENT_ID as ANTHROPIC_CLIENT_ID,
  computeUserAgent,
  resolveClaudeCodeVersion,
} from "../../extensions/sypi-anthropic-billing/auth.ts";
import { CLAUDE_CODE_TOOL_NAMES } from "../../extensions/sypi-anthropic-billing/convert.ts";
import {
  ADAPTIVE_THINKING_OAUTH_BETAS,
  REQUIRED_OAUTH_BETAS,
} from "../../extensions/sypi-anthropic-billing/stream.ts";
import {
  ANTIGRAVITY_CLIENT_ID,
  ANTIGRAVITY_FALLBACK_VERSION,
  antigravityUserAgent,
  GEMINI_CLI_CLIENT_ID,
  GEMINI_CLI_FALLBACK_VERSION,
  GEMINI_CLI_LOGIN_MODEL,
  geminiCliUserAgent,
} from "../../extensions/sypi-google-oauth/index.ts";
import {
  KIMI_CLIENT_ID,
  KIMI_UPSTREAM_VERSION,
  KIMI_USER_AGENT,
} from "../../extensions/sypi-kimi-oauth/index.ts";
import { MINIMAX_CLIENT_ID } from "../../extensions/sypi-minimax-oauth/index.ts";
import { geminiInstalledVersion, kimiInstalledVersion, sourceLiteral } from "./installed.ts";
import { REPO_ROOT } from "./root.ts";

export interface IdentityFieldSpec {
  /** Which part of the presented identity this is. */
  readonly field: string;
  /** What this project puts on the wire, composed from the shipped code. */
  readonly presented: () => string;
  /** Reads the real client on this machine. Omitted when none can be read. */
  readonly installed?: () => string | undefined;
  /** Required when `installed` is omitted: what was looked for, and why it is not there. */
  readonly noClientReason?: string;
}

export interface IdentitySpec {
  readonly id: string;
  readonly provider: string;
  /** Repository-relative module holding this identity's literals. */
  readonly module: string;
  readonly fields: readonly IdentityFieldSpec[];
}

/**
 * A version placeholder pins the shape of a composed value without pinning the
 * version inside it, so the recorded observation stays valid across a client
 * release while still catching a changed product token or separator.
 */
const VERSION_PLACEHOLDER = "0.0.0";
const PLATFORM_PLACEHOLDER = "darwin";
const ARCH_PLACEHOLDER = "arm64";

/** The inherited core's xAI client id is module-private, so it is read as text. */
const XAI_MODULE = "packages/ai/src/auth/oauth/xai.ts";
const XAI_CLIENT_ID_LITERAL = /XAI_CLIENT_ID\s*=\s*"([^"]+)"/u;

function xaiClientId(): string {
  return (
    sourceLiteral(join(REPO_ROOT, XAI_MODULE), XAI_CLIENT_ID_LITERAL) ??
    `<not found in ${XAI_MODULE}>`
  );
}

export const IDENTITY_REGISTRY: readonly IdentitySpec[] = [
  {
    id: "anthropic",
    provider: "anthropic",
    module: "extensions/sypi-anthropic-billing/auth.ts",
    fields: [
      {
        field: "user-agent",
        presented: () => computeUserAgent(() => VERSION_PLACEHOLDER, {}),
        noClientReason:
          "the installed client's user-agent shape cannot be read back from the binary; the version inside it is checked separately",
      },
      {
        field: "version-fallback",
        presented: () => CLAUDE_CODE_VERSION_FALLBACK,
        installed: resolveClaudeCodeVersion,
      },
      {
        field: "client-id",
        presented: () => ANTHROPIC_CLIENT_ID,
        noClientReason: "the client id is not printed by any installed-client command",
      },
      {
        field: "beta-flags",
        presented: () => REQUIRED_OAUTH_BETAS.join(","),
        noClientReason:
          "beta flags are only observable on a live request, not from the installed client",
      },
      {
        field: "beta-flags-adaptive",
        presented: () => ADAPTIVE_THINKING_OAUTH_BETAS.join(","),
        noClientReason:
          "beta flags are only observable on a live request, not from the installed client",
      },
      {
        field: "tool-names",
        presented: () => CLAUDE_CODE_TOOL_NAMES.join(","),
        noClientReason:
          "the registered tool names are only observable on a live request, not from the installed client",
      },
    ],
  },
  {
    id: "gemini-cli",
    provider: "google",
    module: "extensions/sypi-google-oauth/index.ts",
    fields: [
      {
        field: "user-agent",
        presented: () =>
          geminiCliUserAgent({
            version: VERSION_PLACEHOLDER,
            model: GEMINI_CLI_LOGIN_MODEL,
            platform: PLATFORM_PLACEHOLDER,
            arch: ARCH_PLACEHOLDER,
          }),
        noClientReason: "the user-agent shape is not printed by the installed client",
      },
      {
        field: "version-fallback",
        presented: () => GEMINI_CLI_FALLBACK_VERSION,
        installed: geminiInstalledVersion,
      },
      {
        field: "client-id",
        presented: () => GEMINI_CLI_CLIENT_ID,
        noClientReason: "the client id is not printed by any installed-client command",
      },
    ],
  },
  {
    id: "antigravity",
    provider: "google",
    module: "extensions/sypi-google-oauth/index.ts",
    fields: [
      {
        field: "user-agent",
        presented: () =>
          antigravityUserAgent(VERSION_PLACEHOLDER, PLATFORM_PLACEHOLDER, ARCH_PLACEHOLDER),
        noClientReason: "the client ships closed source and publishes no readable manifest",
      },
      {
        field: "version-fallback",
        presented: () => ANTIGRAVITY_FALLBACK_VERSION,
        noClientReason: "the client ships closed source and publishes no readable manifest",
      },
      {
        field: "client-id",
        presented: () => ANTIGRAVITY_CLIENT_ID,
        noClientReason: "the client ships closed source and publishes no readable manifest",
      },
    ],
  },
  {
    id: "kimi-code",
    provider: "kimi-coding",
    module: "extensions/sypi-kimi-oauth/index.ts",
    fields: [
      {
        field: "user-agent",
        // The version is checked on its own below, so the shape is compared
        // with it swapped out; otherwise a legitimate version bump reads as
        // two drifts.
        presented: () => KIMI_USER_AGENT.replace(KIMI_UPSTREAM_VERSION, VERSION_PLACEHOLDER),
        noClientReason: "the user-agent shape is not printed by the installed client",
      },
      {
        field: "version",
        presented: () => KIMI_UPSTREAM_VERSION,
        installed: () => kimiInstalledVersion(),
      },
      {
        field: "client-id",
        presented: () => KIMI_CLIENT_ID,
        noClientReason: "the client id is not printed by any installed-client command",
      },
    ],
  },
  {
    id: "minimax",
    provider: "minimax",
    module: "extensions/sypi-minimax-oauth/index.ts",
    fields: [
      {
        field: "client-id",
        presented: () => MINIMAX_CLIENT_ID,
        noClientReason: "no first-party client is distributed to read a client id from",
      },
    ],
  },
  {
    id: "xai",
    provider: "xai",
    module: XAI_MODULE,
    fields: [
      {
        field: "client-id",
        presented: xaiClientId,
        noClientReason:
          "the identity is the inherited core's, and no installed client prints its client id",
      },
    ],
  },
];

/**
 * Extension-directory suffixes that mark a first-party identity. The suite
 * walks `extensions/` for these and fails on any directory with no entry above,
 * so a new provider cannot ship an identity nothing watches.
 */
export const IDENTITY_EXTENSION_SUFFIXES = ["-oauth", "-billing"] as const;
