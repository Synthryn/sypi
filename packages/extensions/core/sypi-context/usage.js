const CHARS_PER_TOKEN = 4;
/**
 * The server a namespaced tool belongs to, or undefined for a plain built-in.
 * MCP tools are named `<server>__<tool>` or `mcp__<server>__<tool>`; a name
 * without a `__` separator is not an MCP tool.
 */
export function mcpServerOf(name) {
  const parts = name.split("__");
  if (parts.length < 2) return undefined;
  if (parts[0] === "mcp" && parts.length >= 3) {
    return parts[1] === "" ? undefined : parts[1];
  }
  return parts[0] === "" ? undefined : parts[0];
}
/** Classify prompt items + messages into the category tree, empties dropped. */
export function classifyUsage(input) {
  const categories = [
    ...classifyPromptItems(input.items),
    ...classifyMessages(input.messages),
  ].filter((category) => category.tokens > 0);
  return {
    categories,
    estimatedTokens: categories.reduce((sum, category) => sum + category.tokens, 0),
    reported: input.reported,
  };
}
/**
 * Flatten one category's preview entries across its breakdown, chronologically
 * when every entry is message-backed. Raw entry text is process-local; the
 * caller must sanitise before rendering and never log or persist it.
 */
export function collectPreviewEntries(category) {
  const entries = [];
  const visit = (node) => {
    entries.push(...(node.entries ?? []));
    for (const child of node.children ?? []) visit(child);
  };
  visit(category);
  if (entries.length > 1 && entries.every((entry) => entry.timestamp !== undefined)) {
    entries.sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
  }
  return entries;
}
// ── standing-prompt classification ───────────────────────────────────────────
function classifyPromptItems(items) {
  const systemPrompt = [];
  const systemTools = [];
  const customTools = [];
  const mcpTools = [];
  const contextFiles = [];
  const skills = [];
  for (const item of items) {
    switch (item.kind) {
      case "base-prompt":
      case "append-prompt":
      case "addition":
        systemPrompt.push(leafFromItem(item));
        break;
      case "tool":
        if (item.native) systemTools.push(...breakdownFromItem(item));
        else if (mcpServerOf(item.toolName ?? item.label) !== undefined) {
          mcpTools.push(leafFromItem(item));
        } else customTools.push(leafFromItem(item));
        break;
      case "context-file":
        contextFiles.push(leafFromItem(item));
        break;
      case "skills":
        skills.push(...breakdownFromItem(item));
        break;
    }
  }
  return withoutEmpty([
    aggregate("system-prompt", "system prompt", systemPrompt),
    aggregate("system-tools", "system tools", systemTools),
    aggregate("custom-tools", "custom tools", customTools),
    aggregate("mcp-tools", "mcp tools", mcpTools),
    aggregate("context-files", "memory files", contextFiles),
    aggregate("skills", "skills", skills),
  ]);
}
/** Expand an aggregate item into its children, or itself when it has none. */
function breakdownFromItem(item) {
  if (item.children === undefined || item.children.length === 0) return [leafFromItem(item)];
  return item.children.map((child) => leafFromItem(child));
}
function leafFromItem(item) {
  return {
    id: `item:${item.id}`,
    label: item.label,
    tokens: item.tokens,
    entries: [{ breadcrumb: [item.label], tokens: item.tokens, text: item.text }],
  };
}
// ── message classification ───────────────────────────────────────────────────
/**
 * Classify messages into user / agent text / agent thinking / agent tool-call
 * splits, per-tool output children, extension messages, and compacted data.
 */
function classifyMessages(messages) {
  const user = [];
  const agentText = [];
  const agentThinking = [];
  const agentToolCalls = [];
  const bash = [];
  const compacted = [];
  const toolResults = new Map();
  const customMessages = new Map();
  for (const raw of messages) {
    const message = asRecord(raw);
    if (message === undefined) continue;
    const timestamp = numberField(message, "timestamp");
    switch (message["role"]) {
      case "user": {
        const text = contentText(message["content"]);
        user.push({ timestamp, breadcrumb: ["user"], tokens: textTokens(text), text });
        break;
      }
      case "assistant":
        classifyAssistant(message, timestamp, agentText, agentThinking, agentToolCalls);
        break;
      case "toolResult": {
        const name = stringField(message, "toolName") ?? "tool";
        const text = contentText(message["content"]);
        appendEntry(toolResults, name, {
          timestamp,
          breadcrumb: [name],
          tokens: textTokens(text),
          text,
        });
        break;
      }
      case "custom": {
        const type = stringField(message, "customType") ?? "custom";
        const text = contentText(message["content"]);
        appendEntry(customMessages, type, {
          timestamp,
          breadcrumb: [type],
          tokens: textTokens(text),
          text,
        });
        break;
      }
      case "bashExecution": {
        if (message["excludeFromContext"] === true) break;
        const text = `$ ${stringField(message, "command") ?? ""}\n${stringField(message, "output") ?? ""}`;
        bash.push({ timestamp, breadcrumb: ["bash"], tokens: textTokens(text), text });
        break;
      }
      case "branchSummary":
      case "compactionSummary": {
        const text = stringField(message, "summary") ?? "";
        compacted.push({
          timestamp,
          breadcrumb: [message["role"] === "branchSummary" ? "branch" : "compaction"],
          tokens: textTokens(text),
          text,
        });
        break;
      }
      default:
        break;
    }
  }
  const toolOutput = aggregate(
    "tool-output",
    "tool output",
    withoutEmpty([
      ...[...toolResults.entries()].map(([name, entries]) =>
        leaf(`tool-result:${name}`, name, entries),
      ),
      leaf("bash-executions", "bash executions", bash),
    ]),
  );
  return withoutEmpty([
    leaf("user-messages", "user messages", user),
    leaf("agent-text", "agent text", agentText),
    leaf("agent-thinking", "agent thinking", agentThinking),
    leaf("agent-tool-calls", "agent tool calls", agentToolCalls),
    toolOutput,
    aggregate(
      "extension-messages",
      "extension messages",
      [...customMessages.entries()].map(([type, entries]) =>
        leaf(`custom-message:${type}`, type, entries),
      ),
    ),
    leaf("compacted", "compacted data", compacted),
  ]);
}
function classifyAssistant(message, timestamp, agentText, agentThinking, agentToolCalls) {
  const content = message["content"];
  if (!Array.isArray(content)) return;
  for (const raw of content) {
    const block = asRecord(raw);
    if (block === undefined) continue;
    if (block["type"] === "text" && typeof block["text"] === "string") {
      const text = block["text"];
      agentText.push({ timestamp, breadcrumb: ["assistant"], tokens: textTokens(text), text });
    } else if (block["type"] === "thinking" && typeof block["thinking"] === "string") {
      const text = block["thinking"];
      agentThinking.push({ timestamp, breadcrumb: ["assistant"], tokens: textTokens(text), text });
    } else if (block["type"] === "toolCall" && typeof block["name"] === "string") {
      const name = block["name"];
      const args = safeJson(block["arguments"]);
      agentToolCalls.push({
        timestamp,
        breadcrumb: ["assistant", name],
        tokens: Math.ceil((name.length + args.length) / CHARS_PER_TOKEN),
        text: `${name}(${args})`,
      });
    }
  }
}
// ── the map ──────────────────────────────────────────────────────────────────
export const MAP_COLUMNS = 12;
export const MAP_ROWS = 12;
/**
 * Proportional context-window map from the honest category estimates. Returns
 * undefined without a usable context-window denominator.
 */
export function buildUsageMap(snapshot, columns = MAP_COLUMNS, rows = MAP_ROWS) {
  const contextWindow = snapshot.reported?.contextWindow;
  if (contextWindow === undefined || contextWindow <= 0 || columns <= 0 || rows <= 0) {
    return undefined;
  }
  const cellCount = columns * rows;
  const total = snapshot.estimatedTokens;
  const occupiedCells = (Math.min(Math.max(0, total), contextWindow) / contextWindow) * cellCount;
  const segments = [];
  let cursor = 0;
  if (total > 0 && occupiedCells > 0) {
    for (const category of snapshot.categories) {
      const size = (category.tokens / total) * occupiedCells;
      segments.push({ categoryId: category.id, start: cursor, end: cursor + size });
      cursor += size;
    }
  }
  const cells = [];
  for (let index = 0; index < cellCount; index += 1) {
    if (overlap(index, index + 1, 0, occupiedCells) <= 0) {
      cells.push({ fill: "free" });
      continue;
    }
    let categoryId;
    let best = 0;
    for (const segment of segments) {
      const share = overlap(index, index + 1, segment.start, segment.end);
      if (share > best) {
        categoryId = segment.categoryId;
        best = share;
      }
    }
    cells.push({ categoryId, fill: best >= 0.7 ? "full" : "partial" });
  }
  return { columns, rows, cells };
}
/** Length shared by two half-open numeric ranges. */
function overlap(aStart, aEnd, bStart, bEnd) {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}
// ── formatting shared with the view ──────────────────────────────────────────
/** Compact token count: 1200 → "1.2k", 340000 → "340k", 2500000 → "2.5M". */
export function fmtTokens(count) {
  if (count < 1000) return String(Math.round(count));
  if (count < 10_000) return `${(count / 1000).toFixed(1)}k`;
  if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}
/** Percentage with one decimal below 10%: "0.4%", "4.2%", "96%". */
export function fmtPercent(ratio) {
  const percent = ratio * 100;
  if (percent >= 10) return `${Math.round(percent)}%`;
  const fixed = percent.toFixed(1);
  return `${fixed.endsWith(".0") ? fixed.slice(0, -2) : fixed}%`;
}
// ── helpers ──────────────────────────────────────────────────────────────────
function textTokens(text) {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}
/** Leaf category whose estimate is the exact sum of its preview entries. */
function leaf(id, label, entries) {
  return {
    id,
    label,
    tokens: entries.reduce((sum, entry) => sum + entry.tokens, 0),
    entries,
  };
}
/** Parent whose total is the exact child sum; undefined when empty. */
function aggregate(id, label, children) {
  if (children.length === 0) return undefined;
  return {
    id,
    label,
    tokens: children.reduce((sum, child) => sum + child.tokens, 0),
    children: children.toSorted((a, b) => b.tokens - a.tokens),
  };
}
/** Keep only present categories with a non-zero estimate. */
function withoutEmpty(categories) {
  return categories.filter((category) => category !== undefined && category.tokens > 0);
}
function appendEntry(totals, key, entry) {
  const entries = totals.get(key);
  if (entries === undefined) totals.set(key, [entry]);
  else entries.push(entry);
}
/** Text rendering of string-or-block content; non-text blocks become placeholders. */
function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((raw) => {
      const block = asRecord(raw);
      if (block === undefined) return "";
      if (block["type"] === "text" && typeof block["text"] === "string") return block["text"];
      return `[${typeof block["type"] === "string" ? block["type"] : "block"}]`;
    })
    .join("\n");
}
function asRecord(value) {
  return typeof value === "object" && value !== null ? value : undefined;
}
function stringField(record, key) {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}
function numberField(record, key) {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
function safeJson(value) {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "[unserialisable]";
  }
}
