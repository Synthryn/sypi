/**
 * jardopi-core/tui/toast — notify helpers encoding the UX-doctrine wording
 * (components tier, T-339).
 *
 * `ctx.ui.notify` is jardopi's one-line status receipt, and the doctrine (§1
 * wording, §3 consistency) fixes exactly one style for it: a **lowercase
 * domain prefix**, the plain condition, and — where there is a fix — an
 * em-dash remedy (`"<domain>: <what happened> — <what to do>"`), with **no
 * terminal period**. Severity is mapped by intent, not guessed at the call
 * site: a success receipt is `"info"`, a caught `Error`'s message surfaces
 * **verbatim** as `"warning"`, and a usage/validation refusal is `"error"`.
 *
 * `notifyLine` composes the string; `toasts(ui)` binds the whole set to a UI so
 * a call reads `t.info("roster", "logged in")` rather than hand-assembling the
 * prefix and picking a severity each time.
 */

/** Pi's notify severities. */
export type NotifySeverity = "info" | "warning" | "error";

/** The `ctx.ui` slice a toast needs — just `notify`. */
export interface NotifyUI {
  notify(message: string, type?: NotifySeverity): void;
}

/**
 * Compose a doctrine status line: `"<domain>: <text>"`, with the domain token
 * lowercased (§1: the prefix is lowercase even when the product name is
 * capitalised elsewhere) and an optional ` — <remedy>` appended. A single
 * trailing period on `text` is trimmed so the receipt never ends in a full
 * stop; the rest of the wording (lowercase, no jargon, present tense) is the
 * caller's to get right per §1.
 */
export function notifyLine(domain: string, text: string, remedy?: string): string {
  const body = text.replace(/\.\s*$/, "");
  const line = `${domain.toLowerCase()}: ${body}`;
  return remedy === undefined ? line : `${line} — ${remedy}`;
}

/** The doctrine notify helpers bound to one UI. */
export interface Toasts {
  /** A success receipt at `"info"`: `"<domain>: <text>"` (+ optional remedy). */
  info(domain: string, text: string, remedy?: string): void;
  /** A soft failure/refusal at `"warning"`: `"<domain>: <text>"` (+ optional remedy). */
  warn(domain: string, text: string, remedy?: string): void;
  /** A hard validation error at `"error"`: `"<domain>: <text>"` (+ optional remedy). */
  fail(domain: string, text: string, remedy?: string): void;
  /**
   * Surface a caught error's message **verbatim** at `"warning"` — the throw
   * site owns the wording (§1), so it is not re-prefixed here. A non-`Error`
   * value is coerced to its string form.
   */
  fromError(error: unknown): void;
  /** A malformed-invocation reply at `"warning"`: `"usage: <shape>"`. */
  usage(shape: string): void;
}

/** Bind the doctrine notify helpers to a UI (`ctx.ui`, or a test double). */
export function toasts(ui: NotifyUI): Toasts {
  return {
    info: (domain, text, remedy): void => ui.notify(notifyLine(domain, text, remedy), "info"),
    warn: (domain, text, remedy): void => ui.notify(notifyLine(domain, text, remedy), "warning"),
    fail: (domain, text, remedy): void => ui.notify(notifyLine(domain, text, remedy), "error"),
    fromError: (error): void =>
      ui.notify(error instanceof Error ? error.message : String(error), "warning"),
    usage: (shape): void => ui.notify(`usage: ${shape}`, "warning"),
  };
}
