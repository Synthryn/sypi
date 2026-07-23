/**
 * jardopi-core/tui/toast — notify helpers encoding the UX-doctrine wording:
 * a lowercase domain prefix, no terminal period, an em-dash remedy when one
 * exists. `toasts(ui)` binds the set so a call reads `t.info("roster", "logged in")`.
 */

/** Pi's notify severities. */
export type NotifySeverity = "info" | "warning" | "error";

/** The `ctx.ui` slice a toast needs — just `notify`. */
export interface NotifyUI {
  notify(message: string, type?: NotifySeverity): void;
}

/**
 * Compose a doctrine status line: `"<domain>: <text>"`, domain lowercased,
 * with an optional ` — <remedy>` appended. A trailing period on `text` is trimmed.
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
  /** Surface a caught error's message verbatim at `"warning"`, not re-prefixed. */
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
