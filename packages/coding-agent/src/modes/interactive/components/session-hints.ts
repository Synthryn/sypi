/**
 * Session-start hints: one short tip per session, picked from a small
 * curated set so a returning user is not shown the same line every time.
 * Every hint names exactly one keybinding or slash command that is
 * genuinely bound or registered; the session-hints test enforces that
 * invariant so a future hint cannot advertise something that does not
 * exist.
 */
import { type Keybinding } from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";
import { keyText } from "./keybinding-hints.ts";

export type SessionHint =
  | {
      readonly kind: "key";
      /** Keybinding id that ships a default binding and is wired to a handler. */
      readonly keybinding: Keybinding;
      /** Lowercase tail rendered after the key, e.g. "to expand tool output". */
      readonly text: string;
    }
  | {
      readonly kind: "command";
      /** Slash command name registered in the builtin manifest, e.g. "settings". */
      readonly command: string;
      /** Lowercase tail rendered after the command, e.g. "to change your configuration". */
      readonly text: string;
    };

export const SESSION_HINTS: readonly [SessionHint, ...SessionHint[]] = [
  { kind: "command", command: "settings", text: "to change your configuration" },
  { kind: "command", command: "resume", text: "to reopen a past session" },
  { kind: "command", command: "new", text: "to start a fresh session" },
  { kind: "command", command: "compact", text: "to shorten this chat" },
  { kind: "command", command: "export", text: "to save this session to a file" },
  { kind: "command", command: "name", text: "to label this session" },
  { kind: "command", command: "model", text: "to switch to another model" },
  { kind: "key", keybinding: "app.planMode", text: "to cycle normal, plan, and auto modes" },
  { kind: "key", keybinding: "app.tools.expand", text: "to expand or collapse tool output" },
  { kind: "key", keybinding: "app.message.followUp", text: "to queue a follow-up message" },
  { kind: "key", keybinding: "app.model.select", text: "to choose a model" },
  { kind: "key", keybinding: "app.thinking.toggle", text: "to show or hide thinking blocks" },
];

function hashSessionId(sessionId: string): number {
  let hash = 2166136261;
  for (let index = 0; index < sessionId.length; index += 1) {
    hash ^= sessionId.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Deterministic pick: the same session id always gets the same hint, and
 *  distinct ids spread across the set so a returning user sees variety. */
export function pickSessionHint(sessionId: string): SessionHint {
  return SESSION_HINTS[hashSessionId(sessionId) % SESSION_HINTS.length];
}

/** One themed line: the bound key or registered command in dim, the lesson
 *  in muted. The key part resolves through the live keybinding table so a
 *  rebinding is reflected instead of advertised stale. */
export function renderSessionHint(hint: SessionHint): string {
  const token = hint.kind === "key" ? keyText(hint.keybinding) : `/${hint.command}`;
  return theme.fg("dim", token) + theme.fg("muted", ` ${hint.text}`);
}
