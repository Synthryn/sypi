/**
 * Structured issue drafts and safe export data.
 *
 * Nothing in this module discovers host data. Callers must provide each context
 * value and opt it in explicitly, which keeps a report draft a user-authored
 * local record until they choose to copy it.
 */

export const REPORT_KINDS = ["bug", "behavior", "idea"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export const REPORT_IMPACTS = ["blocked", "degraded", "cosmetic"] as const;
export type ReportImpact = (typeof REPORT_IMPACTS)[number];

export const SAFE_CONTEXT_KEYS = ["app", "platform", "model", "repository", "diagnostic"] as const;
export type SafeContextKey = (typeof SAFE_CONTEXT_KEYS)[number];

export type SafeContext = Readonly<Partial<Record<SafeContextKey, string>>>;

/** Values available to a UI, deliberately excluding paths and session data. */
export type SafeContextSource = Readonly<Partial<Record<SafeContextKey, string>>>;

export interface ReportDraft {
  readonly kind: ReportKind;
  readonly title: string;
  readonly observed: string;
  readonly expected: string;
  readonly steps: string;
  readonly impact: ReportImpact;
  readonly context?: SafeContext;
}

export interface StructuredReportRecord extends ReportDraft {
  readonly version: 2;
  readonly id: string;
  readonly createdAt: number;
  readonly exportedAt?: number;
  readonly archivedAt?: number;
}

export type DraftField = Exclude<keyof ReportDraft, "context">;

export interface DraftProblem {
  readonly field: DraftField;
  readonly message: string;
}

export type SecretKind = "api-key" | "authorization" | "private-key" | "session-token";

export interface SecretFinding {
  readonly field: DraftField | "context";
  readonly kind: SecretKind;
}

const PLACEHOLDERS = new Set(["none", "n/a", "na", "tbd", "todo", "unknown", "-", "..."]);

function nonBlank(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized !== "" && !PLACEHOLDERS.has(normalized);
}

function oneOf<T extends readonly string[]>(values: T, value: unknown): value is T[number] {
  return typeof value === "string" && values.includes(value);
}

// The shared guard lives in profile-schema.ts, which this module cannot take:
// nothing here may import, so a report stays parseable without the profile stack.
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readSafeContext(value: unknown): SafeContext | undefined {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) return undefined;
  const out: Partial<Record<SafeContextKey, string>> = {};
  for (const key of Object.keys(value)) {
    if (!SAFE_CONTEXT_KEYS.includes(key as SafeContextKey)) return undefined;
  }
  for (const key of SAFE_CONTEXT_KEYS) {
    const candidate = value[key];
    if (candidate === undefined) continue;
    if (typeof candidate !== "string" || candidate.trim() === "") return undefined;
    out[key] = candidate;
  }
  return out;
}

/** Keeps only source values selected by a user. Missing or blank values vanish. */
export function selectSafeContext(
  selected: readonly SafeContextKey[],
  source: SafeContextSource,
): SafeContext | undefined {
  const out: Partial<Record<SafeContextKey, string>> = {};
  for (const key of selected) {
    const value = source[key];
    if (typeof value === "string" && value.trim() !== "") out[key] = value;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

export function validateDraft(draft: ReportDraft): readonly DraftProblem[] {
  const issues: DraftProblem[] = [];
  if (!oneOf(REPORT_KINDS, draft.kind))
    issues.push({ field: "kind", message: "choose report kind" });
  for (const field of ["title", "observed", "expected", "steps"] as const) {
    if (!nonBlank(draft[field])) issues.push({ field, message: "write specific detail" });
  }
  if (!oneOf(REPORT_IMPACTS, draft.impact)) {
    issues.push({ field: "impact", message: "choose impact" });
  }
  return issues;
}

const SECRET_PATTERNS: readonly Readonly<{
  readonly kind: SecretKind;
  readonly pattern: RegExp;
}>[] = [
  { kind: "private-key", pattern: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/i },
  { kind: "authorization", pattern: /\bauthorization\s*:\s*(?:bearer|basic)\s+\S+/i },
  { kind: "api-key", pattern: /\b(?:api[_-]?key|x-api-key)\s*[:=]\s*['"]?[A-Za-z0-9_-]{12,}/i },
  { kind: "api-key", pattern: /\b(?:sk|rk|pk)_[A-Za-z0-9_-]{16,}\b/ },
  {
    kind: "session-token",
    pattern: /\b(?:access|refresh|session)[_-]?token\s*[:=]\s*['"]?[A-Za-z0-9_.-]{16,}/i,
  },
];

function detect(value: string): SecretKind | undefined {
  return SECRET_PATTERNS.find(({ pattern }) => pattern.test(value))?.kind;
}

/** Classify one free-text value; the secret itself never enters a finding. */
export function screenTextSecrets(text: string): SecretKind | undefined {
  return detect(text);
}

/** Returns classifications only; secret values never enter a finding or log. */
export function screenDraftSecrets(draft: ReportDraft): readonly SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const field of ["title", "observed", "expected", "steps"] as const) {
    const kind = screenTextSecrets(draft[field]);
    if (kind !== undefined) findings.push({ field, kind });
  }
  for (const value of Object.values(draft.context ?? {})) {
    const kind = detect(value);
    if (kind !== undefined) {
      findings.push({ field: "context", kind });
      break;
    }
  }
  return findings;
}

export function isStructuredReportRecord(value: unknown): value is StructuredReportRecord {
  if (!isPlainObject(value) || value["version"] !== 2) return false;
  const context = readSafeContext(value["context"]);
  if (value["context"] !== undefined && context === undefined) return false;
  const draftBase: Omit<ReportDraft, "context"> = {
    kind: value["kind"] as ReportKind,
    title: typeof value["title"] === "string" ? value["title"] : "",
    observed: typeof value["observed"] === "string" ? value["observed"] : "",
    expected: typeof value["expected"] === "string" ? value["expected"] : "",
    steps: typeof value["steps"] === "string" ? value["steps"] : "",
    impact: value["impact"] as ReportImpact,
  };
  const draft: ReportDraft = context === undefined ? draftBase : { ...draftBase, context };
  return (
    typeof value["id"] === "string" &&
    typeof value["createdAt"] === "number" &&
    (value["exportedAt"] === undefined || typeof value["exportedAt"] === "number") &&
    (value["archivedAt"] === undefined || typeof value["archivedAt"] === "number") &&
    validateDraft(draft).length === 0
  );
}

const KIND_LABEL: Readonly<Record<ReportKind, string>> = {
  bug: "Bug report",
  behavior: "Behavior report",
  idea: "Idea",
};

const CONTEXT_LABEL: Readonly<Record<SafeContextKey, string>> = {
  app: "App/build",
  platform: "Platform/terminal",
  model: "Model/provider",
  repository: "Repository/branch",
  diagnostic: "Diagnostic ID",
};

/** Exact user-authored report, with only explicit safe context included. */
export function buildReportMarkdown(draft: ReportDraft): string {
  if (screenDraftSecrets(draft).length > 0) {
    throw new Error("report draft contains likely credential");
  }
  const lines = [
    `# ${KIND_LABEL[draft.kind]}: ${draft.title.trim()}`,
    "",
    "## Observed result",
    draft.observed.trim(),
    "",
    "## Expected result",
    draft.expected.trim(),
    "",
    "## Steps to reproduce",
    draft.steps.trim(),
    "",
    "## Impact",
    draft.impact,
  ];
  const context = draft.context;
  if (context !== undefined && Object.keys(context).length > 0) {
    lines.push("", "## Included context");
    for (const key of SAFE_CONTEXT_KEYS) {
      const value = context[key];
      if (value !== undefined) lines.push(`- ${CONTEXT_LABEL[key]}: ${value.trim()}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
