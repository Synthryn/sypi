import { Redactor } from "../../../packages/runtime/src/redaction/redactor.ts";
import type { SypiConfig } from "./config/schema.ts";

let cached: { readonly key: string; readonly redactor: Redactor } | undefined;

/**
 * `text` with secrets masked for this client's panels, by the same service and patterns the
 * runtime uses for transcripts and logs. The mask, the on/off switch and the extra patterns are
 * the user's settings; the text a tool receives is never passed through here.
 */
export function maskForDisplay(text: string, config: SypiConfig): string {
  return redactorFor(config).text("display", text);
}

/** The same for what a person approves: masks state their length and never cover a substitution. */
export function maskForApproval(text: string, config: SypiConfig): string {
  return redactorFor(config).approval(text);
}

/** Whether `text` holds what the built-in or the user's own patterns take for a secret, also where display masking is off. */
export function holdsSecret(text: string, config: SypiConfig): boolean {
  return redactorFor(config).forExport(text) !== text;
}

/** A file's text for display: in a secret-file glob every value is masked, whatever it looks like. */
export function maskFileForDisplay(text: string, path: string, config: SypiConfig): string {
  return redactorFor(config).file("display", path, text);
}

/** The diff of the file at `path` a person approves, masked like {@link maskForApproval}. */
export function maskPatchForApproval(patch: string, path: string, config: SypiConfig): string {
  return redactorFor(config).approvalPatch(path, patch);
}

/** A diff of the file at `path` for display; neighbouring context lines are masked like the changed ones. */
export function maskPatchForDisplay(patch: string, path: string, config: SypiConfig): string {
  return redactorFor(config).patch("display", path, patch);
}

/**
 * A tool result with secrets masked. JSON is masked value by value and written back as JSON, so a
 * quote beside a masked value cannot break it; anything else is masked as text.
 */
export function maskResultForDisplay(output: string, config: SypiConfig): string {
  const trimmed = output.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const value: unknown = JSON.parse(trimmed);
      if (typeof value === "object" && value !== null) {
        const masked = redactorFor(config).data("display", value);
        return JSON.stringify(masked, null, trimmed.includes("\n") ? 2 : undefined);
      }
    } catch {
      // Not JSON after all: masked as text below.
    }
  }
  return maskForDisplay(output, config);
}

function redactorFor(config: SypiConfig): Redactor {
  const { redaction, approvals } = config;
  const key = JSON.stringify([
    approvals.redactMask,
    redaction.display,
    redaction.patterns,
    redaction.secretFiles,
    redaction.heldMinLength,
  ]);
  if (cached?.key !== key) {
    cached = {
      key,
      redactor: new Redactor({
        mask: approvals.redactMask,
        surfaces: { display: redaction.display },
        patterns: redaction.patterns,
        secretFiles: redaction.secretFiles,
        heldMinLength: redaction.heldMinLength,
      }),
    };
  }
  return cached.redactor;
}
