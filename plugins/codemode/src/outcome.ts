import type { Fatal } from "./values.ts";

export type DiagnosticKind = Fatal["kind"];
export interface Diagnostic {
  readonly kind: DiagnosticKind;
  readonly message: string;
  readonly line: number | null;
  readonly column: number | null;
  readonly tool: string | null;
  readonly hint: string | null;
}
/** What a nested call came back as; only `completed` carries data, as JSON text. */
export interface ToolOutcome {
  readonly status: "completed" | "denied" | "failed" | "cancelled" | "unknown" | "invalid";
  readonly text: string;
}
export interface CallRecord {
  readonly tool: string;
  readonly status: ToolOutcome["status"];
  readonly ms: number;
}
export interface Outcome {
  readonly ok: boolean;
  /** The program's `return` value as JSON text; empty when it failed. */
  readonly result: string;
  readonly diagnostics: readonly Diagnostic[];
  readonly logs: readonly string[];
  readonly calls: readonly CallRecord[];
}
export const diagnostic = (
  kind: DiagnosticKind,
  message: string,
  extra: Record<string, unknown> = {},
): Diagnostic => ({
  kind,
  message,
  line: typeof extra["line"] === "number" ? extra["line"] : null,
  column: typeof extra["column"] === "number" ? extra["column"] : null,
  tool: typeof extra["tool"] === "string" ? extra["tool"] : null,
  hint: typeof extra["hint"] === "string" ? extra["hint"] : null,
});
export const failure = (
  kind: DiagnosticKind,
  message: string,
  extra: Record<string, unknown> = {},
): Outcome => ({
  ok: false,
  result: "",
  diagnostics: [diagnostic(kind, message, extra)],
  logs: [],
  calls: [],
});
