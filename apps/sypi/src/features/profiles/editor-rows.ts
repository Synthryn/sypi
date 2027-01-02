import {
  parseRuleFileSetting,
  RULE_FILE_SOURCES,
} from "../../../../../packages/runtime/src/context/rule-files.ts";
import type { ProfileEditorConfig } from "../../config/domains/profile-editor.ts";
import type {
  Binding,
  ContextChange,
  Link,
  ProfileDraft,
  ProfileSummary,
  SectionId,
} from "../../runtime/profile-editor.ts";
import { fill } from "../../text/template.ts";

/** What typing into the page's field edits. */
export type Target =
  | "name"
  | "instructions"
  | "skills"
  | "new"
  | "copy"
  | "import"
  | "scan"
  | `follow:${SectionId}`
  | `context:${string}`
  | `package:${number}`;

type RowKind = "text" | "cycle" | "toggle" | "link" | "grants" | "transfer";

export interface Row {
  readonly id: string;
  readonly kind: RowKind;
  readonly label: string;
  readonly value: string;
  /** The section whose source this row's `f`, `z` and `d` keys change. */
  readonly section?: SectionId;
  /** Present on the one row that shows where its section's values come from. */
  readonly link?: Link;
  /** What Enter types into the field; with the text it starts from. */
  readonly edit?: { readonly target: Target; readonly text: string };
}

export const CONTEXT_CHOICES = {
  compaction: ["ask", "auto"],
  boundary: ["next-request", "next-run"],
  method: ["summary", "truncate", "snapcompact", "shake"],
  imageInput: ["inline", "provider-files", "withhold"],
  methodFallback: ["none", "truncate"],
  async: ["off", "on"],
  nativeCompaction: ["off", "on"],
  includeModel: ["off", "on"],
  environmentLine: ["off", "on"],
  skillList: ["on", "off"],
  ruleWalkUp: ["off", "on"],
  workspaceTree: ["off", "shallow", "full"],
  autoPrune: ["off", "on"],
  supersedeReads: ["off", "on"],
  dropUseless: ["off", "on"],
  timeNote: ["off", "on"],
} as const;

const NUMERIC_CONTEXT = new Set([
  "warningThreshold",
  "maxModelRequestsPerTurn",
  "maxModelRequestsPerChild",
  "softRequestsPerChild",
  "maxContinuationsPerTurn",
  "thresholdTokens",
  "keepRecentTokens",
  "shakeTargetTokens",
  "coldResumeMinutes",
  "coldResumeTokens",
  "reserveTokens",
  "summaryMaxBytes",
  "maxRequestBytes",
  "ruleFileMaxBytes",
  "autoPruneKeepLast",
  "timeNoteMinutes",
]);

/** One context setting from the text typed for it: the thresholds and budgets are numbers, the rest is text. */
export const contextChange = (key: string, value: string): ContextChange => ({
  updates: { [key]: NUMERIC_CONTEXT.has(key) ? Number(value) : unescapeLines(value) },
});

const RULE_ROW = "context.ruleFiles:";

/** The stored rule-files value with the source of toggle row `rowId` switched, in source order. */
export function toggledRuleFiles(current: string, rowId: string): string {
  const on = new Set(parseRuleFileSetting(current));
  const name = rowId.slice(RULE_ROW.length);
  if (!on.delete(name)) on.add(name);
  return RULE_FILE_SOURCES.filter((source) => on.has(source)).join(",");
}

/** An id, or a name only one profile has; `null` when the name is shared, `undefined` when unknown. */
export function resolveProfile(
  profiles: readonly ProfileSummary[],
  name: string,
): string | null | undefined {
  const wanted = name.trim().toLowerCase();
  const byId = profiles.find((profile) => profile.id.toLowerCase() === wanted);
  if (byId !== undefined) return byId.id;
  const named = profiles.filter((profile) => profile.name.toLowerCase() === wanted);
  return named.length > 1 ? null : named[0]?.id;
}

/**
 * The one-line field writes a line break as `\n` and a backslash as `\\`, both read back in one
 * pass so that neither becomes the other. A backslash before anything else stays as typed.
 */
const escapeLines = (text: string): string =>
  text.replace(/[\\\n]/g, (found) => (found === "\n" ? "\\n" : "\\\\"));
export const unescapeLines = (text: string): string =>
  text.replace(/\\([\\n])/g, (_, after: string) => (after === "n" ? "\n" : "\\"));

export function linkText(link: Link, labels: ProfileEditorConfig): string {
  if (link.kind === "follow") return fill(labels.linkFollow, { from: link.from });
  return link.kind === "snapshot" ? labels.linkSnapshot : labels.linkOwn;
}

const bindingText = (
  binding: ProfileDraft["binding"],
  bindings: readonly Binding[],
  labels: ProfileEditorConfig,
): string => {
  if (binding === undefined) return labels.noneSelected;
  const known = bindings.find(
    (row) => row.credential === binding.credential && row.model === binding.model,
  );
  return known?.label ?? `${binding.credential} / ${binding.model}`;
};

/** The selected profile's draft as the rows the page lists, in the order `profileEditor.rows` names. */
export function rowsOf(
  draft: ProfileDraft,
  bindings: readonly Binding[],
  labels: ProfileEditorConfig,
): Row[] {
  const none = (text: string): string => (text === "" ? labels.noneSelected : text);
  const lines = draft.instructions.split("\n");
  const shown = lines.slice(0, labels.instructionLines).join(" \u21b5 ");
  const context = draft.context;
  const contextRow = (
    key: keyof typeof context,
    label: string,
    kind: RowKind,
    first: boolean,
  ): Row => ({
    id: `context.${key}`,
    kind,
    label,
    value: String(context[key]),
    section: "context",
    ...(first ? { link: draft.links.context } : {}),
    ...(kind === "text"
      ? { edit: { target: `context:${key}`, text: escapeLines(String(context[key])) } }
      : {}),
  });
  const build: Record<string, () => Row[]> = {
    name: () => [
      {
        id: "name",
        kind: "text",
        label: labels.rowName,
        value: draft.name,
        edit: { target: "name", text: draft.name },
      },
    ],
    instructions: () => [
      {
        id: "instructions",
        kind: "text",
        label: labels.rowInstructions,
        value: none(shown + (lines.length > labels.instructionLines ? " \u2026" : "")),
        section: "instructions",
        link: draft.links.instructions,
        edit: { target: "instructions", text: escapeLines(draft.instructions) },
      },
    ],
    skills: () => [
      {
        id: "skills",
        kind: "text",
        label: labels.rowSkills,
        value: none(draft.skills.join(", ")),
        section: "skills",
        link: draft.links.skills,
        edit: { target: "skills", text: draft.skills.join(", ") },
      },
    ],
    provider: () => [
      {
        id: "provider",
        kind: "cycle",
        label: labels.rowProvider,
        value: bindingText(draft.binding, bindings, labels),
      },
    ],
    accounts: () => [
      {
        id: "accounts",
        kind: "link",
        label: labels.rowAuth,
        value: linkText(draft.links.authReferences, labels),
        section: "authReferences",
        link: draft.links.authReferences,
      },
    ],
    plugins: () => [
      {
        id: "plugins",
        kind: "link",
        label: labels.rowPlugins,
        value: linkText(draft.links.pluginConfiguration, labels),
        section: "pluginConfiguration",
        link: draft.links.pluginConfiguration,
      },
    ],
    packages: () =>
      draft.packages.map((entry, at) => ({
        id: `package:${entry.origin}/${entry.packageId}`,
        kind: "text",
        label: fill(labels.rowPackage, { id: entry.packageId }),
        value: entry.value,
        section: "pluginConfiguration",
        edit: { target: `package:${at}`, text: entry.value },
      })),
    context: () => [
      contextRow("compaction", labels.rowCompaction, "cycle", true),
      contextRow("warningThreshold", labels.rowWarning, "text", false),
      contextRow("boundary", labels.rowBoundary, "cycle", false),
      contextRow("method", labels.rowMethod, "cycle", false),
      contextRow("summaryPrompt", labels.rowSummary, "text", false),
      contextRow("maxModelRequestsPerTurn", labels.rowTurnBudget, "text", false),
      contextRow("maxModelRequestsPerChild", labels.rowChildBudget, "text", false),
      contextRow("softRequestsPerChild", labels.rowSoftChildBudget, "text", false),
      contextRow("maxContinuationsPerTurn", labels.rowContinuations, "text", false),
      ...RULE_FILE_SOURCES.map((name): Row => ({
        id: `context.ruleFiles:${name}`,
        kind: "toggle",
        label: fill(labels.rowRuleFile, { name }),
        value: parseRuleFileSetting(context.ruleFiles)?.includes(name) ? labels.on : labels.off,
        section: "context",
      })),
      contextRow("imageInput", labels.rowImageInput, "cycle", false),
      contextRow("extraRuleFiles", labels.rowExtraRules, "text", false),
      contextRow("ruleFileMaxBytes", labels.rowRuleMax, "text", false),
      contextRow("ruleWalkUp", labels.rowRuleWalkUp, "cycle", false),
      contextRow("ruleUserFile", labels.rowRuleUserFile, "text", false),
      contextRow("thresholdTokens", labels.rowThreshold, "text", false),
      contextRow("keepRecentTokens", labels.rowKeepRecent, "text", false),
      contextRow("reserveTokens", labels.rowReserve, "text", false),
      contextRow("methodFallback", labels.rowFallback, "cycle", false),
      contextRow("methodOrder", labels.rowMethodOrder, "text", false),
      contextRow("async", labels.rowAsyncCompaction, "cycle", false),
      contextRow("shakeTargetTokens", labels.rowShakeTarget, "text", false),
      contextRow("coldResumeMinutes", labels.rowColdResumeMinutes, "text", false),
      contextRow("coldResumeTokens", labels.rowColdResumeTokens, "text", false),
      contextRow("modelThresholds", labels.rowModelThresholds, "text", false),
      contextRow("summaryMaxBytes", labels.rowSummaryMax, "text", false),
      contextRow("maxRequestBytes", labels.rowMaxRequest, "text", false),
      contextRow("includeModel", labels.rowIncludeModel, "cycle", false),
      contextRow("environmentLine", labels.rowEnvironmentLine, "cycle", false),
      contextRow("skillList", labels.rowSkillList, "cycle", false),
      contextRow("workspaceTree", labels.rowWorkspaceTree, "cycle", false),
      contextRow("autoPrune", labels.rowAutoPrune, "cycle", false),
      contextRow("autoPruneKeepLast", labels.rowAutoPruneKeep, "text", false),
      contextRow("supersedeReads", labels.rowSupersedeReads, "cycle", false),
      contextRow("dropUseless", labels.rowDropUseless, "cycle", false),
      contextRow("timeNote", labels.rowTimeNote, "cycle", false),
      contextRow("timeNoteMinutes", labels.rowTimeNoteMinutes, "text", false),
    ],
    permissions: () => [
      { id: "grants", kind: "grants", label: labels.rowGrants, value: labels.rowGrantsValue },
    ],
    transfer: () => [
      {
        id: "transfer",
        kind: "transfer",
        label: labels.rowTransfer,
        value: labels.rowTransferValue,
      },
    ],
  };
  return labels.rows.flatMap((name) => build[name]?.() ?? []);
}
