/**
 * jardopi-context/measure — pure system-prompt carving.
 *
 * Splits the assembled system prompt into semantic items so every token in the
 * standing prompt is attributed to what put it there. Splitting keys off the
 * structural markers Pi's own `buildSystemPrompt()` emits deterministically
 * (verified against the host's `dist/core/system-prompt.js`, 0.80.x):
 *
 *   - context files  `<project_instructions path="…">…</project_instructions>`
 *     inside one `<project_context>…</project_context>` section
 *   - skills         the "The following skills provide specialized
 *     instructions" intro sentence through `</available_skills>`
 *   - footer         an optional `Current date: …` line plus the
 *     `Current working directory: <cwd>` line — anything AFTER the footer was
 *     appended by `before_agent_start` handlers (extension prompt additions)
 *
 * Every item's `tokens` is a plain chars/4 estimate of exactly the text it
 * owns — never rescaled to any external total (T-319). No pi API access, so
 * the whole module is unit-testable with hand-built prompts.
 */

/** Chars-per-token estimate factor (the same chars/4 heuristic the host uses). */
const CHARS_PER_TOKEN = 4;

/** One model-visible skill before Pi adds its XML transport framing. */
export interface SkillSlice {
  name: string;
  description: string;
  filePath: string;
}

/** The slice of Pi's BuildSystemPromptOptions that carving needs (owned copy). */
export interface PromptOptionsSlice {
  cwd: string;
  /** Home directory used to abbreviate context-file labels; omitted disables it. */
  homeDir?: string | undefined;
  customPrompt?: string | undefined;
  appendSystemPrompt?: string | undefined;
  contextFilePaths?: readonly string[] | undefined;
  skills?: readonly SkillSlice[] | undefined;
}

/** One active tool as it contributes to the standing context. */
export interface ToolSlice {
  name: string;
  /** Sent to the provider with every request. */
  description: string;
  /** JSON-serialised parameter schema; also sent with every request. */
  parametersJson: string;
  /** One-line snippet Pi renders into the prompt's Available-tools list. */
  snippet?: string | undefined;
  /** Guideline bullets Pi renders into the prompt's Guidelines section. */
  guidelines: readonly string[];
  /** Provenance: "builtin" for Pi's own tools, else the contributing package. */
  source: string;
}

export type PromptItemKind =
  | "base-prompt"
  | "append-prompt"
  | "context-file"
  | "skills"
  | "tool"
  | "addition";

/** One measured slice of the standing prompt/tool surface. */
export interface PromptItem {
  /** Stable id, unique within one carve. */
  id: string;
  kind: PromptItemKind;
  /** Human label without embedded hierarchy. */
  label: string;
  /** True for Pi-native content (base prompt, built-in tools, skills, files). */
  native: boolean;
  /** Tool name for kind:"tool" items — lets the classifier split MCP vs custom. */
  toolName?: string | undefined;
  chars: number;
  /** chars/4 estimate of exactly `text` — never rescaled. */
  tokens: number;
  /** Raw carved text for preview. Process-local; never logged or persisted. */
  text: string;
  /** Constituent sub-items (individual built-in tools / skills), largest first. */
  children?: readonly PromptItem[] | undefined;
}

/** Half-open [start, end) character range within the base prompt. */
interface Span {
  start: number;
  end: number;
}

/** chars/4 token estimate for a text slice. */
export function textTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/**
 * Carve the assembled system prompt into semantic items: base prompt, appended
 * prompt, context files, skills, per-tool contributions, and whatever
 * `before_agent_start` handlers appended after Pi's footer.
 */
export function carvePrompt(
  systemPrompt: string,
  options: PromptOptionsSlice,
  tools: readonly ToolSlice[] = [],
): PromptItem[] {
  const items: PromptItem[] = [];
  const carved: Span[] = [];

  const footer = findFooter(systemPrompt, options.cwd);
  const base = footer === undefined ? systemPrompt : systemPrompt.slice(0, footer.start);
  const custom = options.customPrompt !== undefined && options.customPrompt.length > 0;

  // A --system-prompt run has no Available-tools/Guidelines lists to carve.
  carveTools(custom ? "" : base, tools, items, carved);
  carveContextFiles(base, options, items, carved);
  carveSkills(base, options, items, carved);
  carveAppendPrompt(base, options, items, carved);

  items.unshift(
    promptItem(
      "base-prompt",
      "base-prompt",
      custom ? "custom prompt (--system-prompt)" : "base prompt",
      true,
      removeSpans(base, carved),
    ),
  );

  if (footer !== undefined && footer.end < systemPrompt.length) {
    const added = systemPrompt.slice(footer.end);
    if (added.trim().length > 0) {
      items.push(promptItem("addition", "addition", "extension prompt additions", false, added));
    }
  }
  return items;
}

/**
 * Per-tool contributions: the definition payload (name + description + schema)
 * plus any Available-tools snippet / Guidelines bullets carved out of the base
 * prompt. Built-in tools collapse into one native aggregate with children.
 */
function carveTools(
  base: string,
  tools: readonly ToolSlice[],
  items: PromptItem[],
  carved: Span[],
): void {
  const builtin: PromptItem[] = [];
  for (const tool of tools) {
    const definition = `${tool.name}: ${tool.description}\n${tool.parametersJson}`;
    if (tool.source === "builtin") {
      builtin.push({
        ...promptItem(`tool:builtin:${tool.name}`, "tool", tool.name, true, definition),
        toolName: tool.name,
      });
      continue;
    }
    let promptText = "";
    if (tool.snippet !== undefined) {
      const span = findExact(base, `\n- ${tool.name}: ${tool.snippet}`);
      if (span !== undefined) {
        promptText += base.slice(span.start, span.end);
        carved.push(span);
      }
    }
    for (const guideline of tool.guidelines) {
      const span = findExact(base, `\n- ${guideline.trim()}`);
      if (span !== undefined) {
        promptText += base.slice(span.start, span.end);
        carved.push(span);
      }
    }
    items.push({
      ...promptItem(
        `tool:${tool.source}:${tool.name}`,
        "tool",
        tool.name,
        false,
        promptText + definition,
      ),
      toolName: tool.name,
    });
  }
  if (builtin.length > 0) {
    builtin.sort((a, b) => b.tokens - a.tokens);
    items.push(
      aggregateItem("tool:builtin", "tool", `built-in tools (${builtin.length})`, true, builtin),
    );
  }
}

/** Context-file contents, without Pi's XML transport scaffolding. */
function carveContextFiles(
  base: string,
  options: PromptOptionsSlice,
  items: PromptItem[],
  carved: Span[],
): void {
  const section = findDelimited(base, "<project_context>", "</project_context>");
  if (section === undefined) return;
  for (const filePath of options.contextFilePaths ?? []) {
    const content = contextFileContent(base, filePath);
    if (content === undefined) continue;
    items.push(
      promptItem(
        `context-file:${filePath}`,
        "context-file",
        abbreviateHome(filePath, options.homeDir),
        true,
        content,
      ),
    );
  }
  carved.push(expandLineBreaks(base, section));
}

/** The skills section, with one child per skill's semantic record. */
function carveSkills(
  base: string,
  options: PromptOptionsSlice,
  items: PromptItem[],
  carved: Span[],
): void {
  const open = "The following skills provide specialized instructions";
  const start = base.lastIndexOf(open);
  if (start === -1) return;
  const closeStart = base.indexOf("</available_skills>", start);
  if (closeStart === -1) return;
  carved.push(expandLineBreaks(base, { start, end: closeStart + "</available_skills>".length }));

  const children = (options.skills ?? [])
    .map((skill) =>
      promptItem(
        `skill:${skill.name}`,
        "skills",
        skill.name,
        true,
        [skill.name, skill.description, skill.filePath].join("\n"),
      ),
    )
    .toSorted((a, b) => b.tokens - a.tokens);
  if (children.length === 0) return;
  items.push(aggregateItem("skills", "skills", `skills (${children.length})`, true, children));
}

/** The --append-system-prompt text, carved out of the base prompt when present. */
function carveAppendPrompt(
  base: string,
  options: PromptOptionsSlice,
  items: PromptItem[],
  carved: Span[],
): void {
  const append = options.appendSystemPrompt;
  if (append === undefined || append.length === 0) return;
  // Pi inserts the append section before the generated context/skills sections,
  // so prefer a match that ends before either of them starts.
  const generatedStarts = [
    findDelimited(base, "<project_context>", "</project_context>")?.start,
    base.lastIndexOf("The following skills provide specialized instructions"),
  ].filter((start): start is number => start !== undefined && start !== -1);
  const generatedStart = generatedStarts.length === 0 ? base.length : Math.min(...generatedStarts);
  const bounded = base.lastIndexOf(append, Math.max(0, generatedStart - append.length));
  const start = bounded === -1 ? base.lastIndexOf(append) : bounded;
  if (start === -1) return;
  items.push(promptItem("append-prompt", "append-prompt", "appended system prompt", true, append));
  carved.push({ start, end: start + append.length });
}

/** Build one measured item with derived char/token sizes. */
function promptItem(
  id: string,
  kind: PromptItemKind,
  label: string,
  native: boolean,
  text: string,
): PromptItem {
  return { id, kind, label, native, chars: text.length, tokens: textTokens(text), text };
}

/** Aggregate whose totals are the exact sum of its children. */
function aggregateItem(
  id: string,
  kind: PromptItemKind,
  label: string,
  native: boolean,
  children: readonly PromptItem[],
): PromptItem {
  return {
    ...promptItem(id, kind, label, native, children.map((child) => child.text).join("\n")),
    chars: children.reduce((sum, child) => sum + child.chars, 0),
    tokens: children.reduce((sum, child) => sum + child.tokens, 0),
    children,
  };
}

/** Replace a leading home-directory prefix with `~` for compact labels. */
function abbreviateHome(path: string, homeDir: string | undefined): string {
  if (homeDir === undefined || homeDir.length === 0) return path;
  if (path === homeDir) return "~";
  return path.startsWith(`${homeDir}/`) ? `~${path.slice(homeDir.length)}` : path;
}

/** Remove the given spans from text (tolerating overlaps); return the remainder. */
function removeSpans(text: string, spans: Span[]): string {
  const sorted = spans.toSorted((a, b) => a.start - b.start);
  let remainder = "";
  let cursor = 0;
  for (const span of sorted) {
    if (span.start > cursor) remainder += text.slice(cursor, span.start);
    cursor = Math.max(cursor, span.end);
  }
  return remainder + text.slice(cursor);
}

/**
 * Pi's dynamic footer: the last `Current working directory: <cwd>` line, plus
 * the `Current date: …` line when the host version emits one before it.
 */
function findFooter(systemPrompt: string, cwd: string): Span | undefined {
  const cwdLine = `\nCurrent working directory: ${cwd.replace(/\\/g, "/")}`;
  const start = systemPrompt.lastIndexOf(cwdLine);
  if (start === -1) return undefined;
  const dateStart = systemPrompt.lastIndexOf("\nCurrent date: ", start);
  if (
    dateStart !== -1 &&
    /^\nCurrent date: \d{4}-\d{2}-\d{2}$/.test(systemPrompt.slice(dateStart, start))
  ) {
    return { start: dateStart, end: start + cwdLine.length };
  }
  return { start, end: start + cwdLine.length };
}

/** Span of the first exact occurrence of `needle`, or undefined. */
function findExact(haystack: string, needle: string): Span | undefined {
  const start = haystack.indexOf(needle);
  return start === -1 ? undefined : { start, end: start + needle.length };
}

/** Span of one complete `open…close` transport wrapper. */
function findDelimited(text: string, open: string, close: string): Span | undefined {
  const start = text.indexOf(open);
  if (start === -1) return undefined;
  const closeStart = text.indexOf(close, start + open.length);
  return closeStart === -1 ? undefined : { start, end: closeStart + close.length };
}

/** One context file's content without its project-instructions wrapper. */
function contextFileContent(systemPrompt: string, filePath: string): string | undefined {
  const open = `<project_instructions path="${filePath}">`;
  const wrapper = findDelimited(systemPrompt, open, "</project_instructions>");
  if (wrapper === undefined) return undefined;
  let start = wrapper.start + open.length;
  let end = wrapper.end - "</project_instructions>".length;
  if (systemPrompt.startsWith("\r\n", start)) start += 2;
  else if (systemPrompt[start] === "\n") start += 1;
  if (systemPrompt.slice(Math.max(start, end - 2), end) === "\r\n") end -= 2;
  else if (systemPrompt[end - 1] === "\n") end -= 1;
  return systemPrompt.slice(start, end);
}

/** Widen a generated-section span to swallow its transport-only line breaks. */
function expandLineBreaks(text: string, span: Span): Span {
  let start = span.start;
  let end = span.end;
  while (start > 0 && (text[start - 1] === "\n" || text[start - 1] === "\r")) start -= 1;
  while (end < text.length && (text[end] === "\n" || text[end] === "\r")) end += 1;
  return { start, end };
}
