/**
 * System prompt construction and project context loading
 */

import { getAgentDir } from "../config.ts";
import { readProfilePromptGuidelines } from "./session-prompt.ts";
import { formatSkillsForPrompt, type Skill } from "./skills.ts";

/** One profile-owned prompt guideline: its text plus an on/off switch. */
export interface PromptGuidelineEntry {
  readonly text: string;
  /** `false` hides the entry; omitted means enabled. */
  readonly enabled?: boolean;
}

export interface BuildSystemPromptOptions {
  /** Custom system prompt (replaces default). */
  customPrompt?: string;
  /** Tools to include in prompt. Default: [read, bash, edit, write] */
  selectedTools?: string[];
  /** Optional one-line tool snippets keyed by tool name. */
  toolSnippets?: Record<string, string>;
  /** Additional guideline bullets appended to the default system prompt guidelines. */
  promptGuidelines?: string[];
  /**
   * Profile-owned guideline entries for the Guidelines section. When present
   * (even empty) they replace the built-in default guidelines; when absent the
   * defaults apply. Tool-sourced `promptGuidelines` still append in both cases.
   * When omitted here, the active profile is consulted (default agent dir,
   * global layer only — never the trusted project override).
   */
  profilePromptGuidelines?: readonly PromptGuidelineEntry[];
  appendSystemPrompt?: string;
  cwd: string;
  /** Already read from disk by the caller; context files are never re-read here. */
  contextFiles?: Array<{ path: string; content: string }>;
  /** Already read from disk by the caller; this builder never touches the filesystem. */
  skills?: Skill[];
}

function projectContextSection(
  contextFiles: ReadonlyArray<{ path: string; content: string }>,
): string {
  if (contextFiles.length === 0) {
    return "";
  }
  let section = "\n\n<project_context>\n\nProject-specific instructions and guidelines:\n\n";
  for (const { path: filePath, content } of contextFiles) {
    section += `<project_instructions path="${filePath}">\n${content}\n</project_instructions>\n\n`;
  }
  return `${section}</project_context>\n`;
}

// Skills are addressed by path, so a prompt that advertises them without the
// read tool would name files the model has no way to open.
function skillsSection(skills: Skill[], hasRead: boolean): string {
  return hasRead && skills.length > 0 ? formatSkillsForPrompt(skills) : "";
}

export function buildSystemPrompt(options: BuildSystemPromptOptions): string {
  const {
    customPrompt,
    selectedTools,
    toolSnippets,
    promptGuidelines,
    appendSystemPrompt,
    cwd,
    contextFiles: providedContextFiles,
    skills: providedSkills,
  } = options;
  const promptCwd = cwd.replace(/\\/g, "/");

  const appendSection = appendSystemPrompt ? `\n\n${appendSystemPrompt}` : "";

  const contextFiles = providedContextFiles ?? [];
  const skills = providedSkills ?? [];

  if (customPrompt) {
    const customPromptHasRead = !selectedTools || selectedTools.includes("read");
    return `${customPrompt}${appendSection}${projectContextSection(contextFiles)}${skillsSection(
      skills,
      customPromptHasRead,
    )}\nCurrent working directory: ${promptCwd}`;
  }

  // Profile guidelines resolve in the builder (not the session, which is
  // ratcheted for size): default agent dir, global layer only — the trusted
  // project override is session-scope state the builder cannot see.
  const profilePromptGuidelines =
    options.profilePromptGuidelines ??
    readProfilePromptGuidelines({
      cwd,
      agentDir: getAgentDir(),
      projectTrusted: false,
    });

  // A tool appears in Available tools only when the caller provides a one-line snippet.
  const tools = selectedTools || ["read", "bash", "edit", "write"];
  const visibleTools = tools.filter((name) => !!toolSnippets?.[name]);
  const toolsList =
    visibleTools.length > 0
      ? visibleTools.map((name) => `- ${name}: ${toolSnippets?.[name] ?? ""}`).join("\n")
      : "(none)";

  const guidelinesList: string[] = [];
  const guidelinesSet = new Set<string>();
  const addGuideline = (guideline: string): void => {
    if (guidelinesSet.has(guideline)) {
      return;
    }
    guidelinesSet.add(guideline);
    guidelinesList.push(guideline);
  };

  const hasBash = tools.includes("bash");
  const hasGrep = tools.includes("grep");
  const hasFind = tools.includes("find");
  const hasLs = tools.includes("ls");
  const hasRead = tools.includes("read");

  if (profilePromptGuidelines === undefined) {
    if (hasBash && !hasGrep && !hasFind && !hasLs) {
      addGuideline("Use bash for file operations like ls, rg, find");
    }
    addGuideline("Be concise in your responses");
    addGuideline("Show file paths clearly when working with files");
    addGuideline(
      "Before finishing, run the project's full test suite and fix every failing test at its source. A failing test is in scope even when it is outside the literal request.",
    );
    addGuideline(
      "When the test command bundles non-test gates (lint, build, coverage, spelling), prefer the suite-only variant (e.g. npm run testonly) and run only the affected test file while iterating; run the full suite once when the work is complete.",
    );
    addGuideline(
      "When code contradicts its documented contract (README, comments, or tests), align the code with the contract.",
    );
  } else {
    for (const entry of profilePromptGuidelines) {
      if (entry.enabled === false) {
        continue;
      }
      const normalized = entry.text.trim();
      if (normalized.length > 0) {
        addGuideline(normalized);
      }
    }
  }

  for (const guideline of promptGuidelines ?? []) {
    const normalized = guideline.trim();
    if (normalized.length > 0) {
      addGuideline(normalized);
    }
  }

  const guidelines = guidelinesList.map((g) => `- ${g}`).join("\n");

  // The documentation pointers this block used to carry are assembled outside
  // this tree, where they are profile-gated and cost nothing unless asked for.
  const prompt = `You are an expert coding assistant operating inside sypi, a coding agent harness. You help users by reading files, executing commands, editing code, and writing new files.

Available tools:
${toolsList}

In addition to the tools above, you may have access to other custom tools depending on the project.

Guidelines:
${guidelines}`;

  return `${prompt}${appendSection}${projectContextSection(contextFiles)}${skillsSection(
    skills,
    hasRead,
  )}\nCurrent working directory: ${promptCwd}`;
}
