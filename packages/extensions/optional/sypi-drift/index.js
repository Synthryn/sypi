export const DEFAULT_DRIFT_CONFIG = Object.freeze({
  classifier: false,
  detour: true,
  detourThreshold: 12,
  night: Object.freeze({ start: 22, end: 7 }),
  rateLimitMs: 300_000,
});

const READ_SEARCH_TOOLS = new Set([
  "read",
  "grep",
  "glob",
  "list",
  "list_dir",
  "find",
  "search",
  "codebase_search",
  "code_intel",
  "view",
]);
const MUTATION_TOOLS = new Set(["edit", "write", "ast_edit", "apply_patch"]);
const DESTRUCTIVE_BASH =
  /\b(rm\s+-\w*[rf]|rmdir\b|git\s+reset\s+--hard|git\s+clean\s+-\w*[fd]|git\s+checkout\s+--\s|git\s+push\s+.*--force|--force-with-lease|drop\s+(?:table|database)|truncate\s+table|delete\s+from\b|mkfs|dd\s+if=|>\s*\/dev\/|chmod\s+-R|chown\s+-R)/i;
const CONTEXT_CAP = 1500;

function positiveInteger(value, fallback) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function nightWindow(value) {
  if (value === false) return false;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { start, end } = value;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start > 23 ||
    end < 0 ||
    end > 23
  )
    return undefined;
  return { start, end };
}

export function readDriftConfig(ctx) {
  const raw = ctx.readScopedSettings("drift");
  const settings = typeof raw === "object" && raw !== null ? raw : {};
  return {
    classifier:
      typeof settings.classifier === "boolean"
        ? settings.classifier
        : DEFAULT_DRIFT_CONFIG.classifier,
    detour: typeof settings.detour === "boolean" ? settings.detour : DEFAULT_DRIFT_CONFIG.detour,
    detourThreshold: positiveInteger(
      settings.detourThreshold,
      DEFAULT_DRIFT_CONFIG.detourThreshold,
    ),
    night: nightWindow(settings.night) ?? DEFAULT_DRIFT_CONFIG.night,
    rateLimitMs: positiveInteger(settings.rateLimitMs, DEFAULT_DRIFT_CONFIG.rateLimitMs),
  };
}

export function isNight(now, window) {
  if (window === false || window.start === window.end) return false;
  const hour = now.getHours();
  return window.start < window.end
    ? hour >= window.start && hour < window.end
    : hour >= window.start || hour < window.end;
}

export function candidateOp(toolName, input) {
  if (toolName === "edit" || toolName === "write") {
    const path = typeof input.path === "string" ? input.path : "?";
    return { label: `${toolName} ${path}` };
  }
  if (toolName === "apply_patch") return { label: "apply_patch" };
  if (toolName === "ast_edit" && input.op === "apply") {
    const paths = Array.isArray(input.paths) ? input.paths.join(", ") : "?";
    return { label: `ast_edit apply ${paths}` };
  }
  if (
    toolName === "bash" &&
    typeof input.command === "string" &&
    DESTRUCTIVE_BASH.test(input.command)
  ) {
    const command = input.command;
    return { label: `bash: ${command.length > 80 ? `${command.slice(0, 77)}...` : command}` };
  }
  return undefined;
}

function entryText(entry) {
  if (typeof entry !== "object" || entry === null) return undefined;
  const record = entry;
  const message = record.message ?? record.data ?? record;
  if (typeof message !== "object" || message === null) return undefined;
  if (message.role !== "user" && message.role !== "assistant") return undefined;
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return undefined;
  const text = message.content
    .filter(
      (part) =>
        typeof part === "object" &&
        part !== null &&
        part.type === "text" &&
        typeof part.text === "string",
    )
    .map((part) => part.text)
    .join("\n")
    .trim();
  return text === "" ? undefined : text;
}

export function recentContext(ctx) {
  let entries;
  try {
    entries = ctx.sessionManager?.getEntries?.() ?? [];
  } catch {
    return "";
  }
  if (!Array.isArray(entries)) return "";
  const text = entries
    .map(entryText)
    .filter((value) => value !== undefined)
    .slice(-4)
    .join("\n")
    .trim();
  return text.length > CONTEXT_CAP ? text.slice(text.length - CONTEXT_CAP) : text;
}

export function buildPrompt(context, candidate) {
  const prior = context.trim() === "" ? "(no recent task context available)" : context.trim();
  return (
    `Recent task context:\n${prior}\n\n` +
    `Action about to run: ${candidate.label}\n\n` +
    "Does the agent need to ask a clarifying question before this action? Reply only JSON: " +
    '{"needQuestion":boolean,"question":string}.'
  );
}

export function parseDecision(text) {
  if (typeof text !== "string") return undefined;
  try {
    const value = JSON.parse(text);
    if (
      typeof value !== "object" ||
      value === null ||
      typeof value.needQuestion !== "boolean" ||
      typeof value.question !== "string"
    )
      return undefined;
    return { needQuestion: value.needQuestion, question: value.question };
  } catch {
    return undefined;
  }
}

export class RateLimiter {
  #last = new Map();

  constructor(windowMs) {
    this.windowMs = windowMs;
  }

  allow(key, now) {
    const prior = this.#last.get(key);
    if (prior !== undefined && now - prior < this.windowMs) return false;
    this.#last.set(key, now);
    return true;
  }

  reset(key) {
    this.#last.delete(key);
  }
}

export function classifyTool(toolName, input) {
  if (toolName === "ast_edit") return input.op === "apply" ? "reset" : "increment";
  if (MUTATION_TOOLS.has(toolName)) return "reset";
  return READ_SEARCH_TOOLS.has(toolName) ? "increment" : "ignore";
}

export class DetourCounter {
  #count = 0;

  record(toolName, input) {
    const effect = classifyTool(toolName, input);
    if (effect === "increment") this.#count += 1;
    else if (effect === "reset") this.#count = 0;
    return effect;
  }

  crossed(threshold) {
    return this.#count >= threshold;
  }

  get value() {
    return this.#count;
  }
}

export function detourNudge(count) {
  return (
    `drift check: ${count} reads/searches since your last edit and no change committed. ` +
    "Restate the plan (what you're about to change and why), or ask the user a clarifying " +
    "question if the task is ambiguous — don't keep exploring on an unstated assumption."
  );
}

export function registerDrift(api, now = () => Date.now()) {
  const counter = new DetourCounter();
  let limiterWindow = DEFAULT_DRIFT_CONFIG.rateLimitMs;
  let limiter = new RateLimiter(limiterWindow);
  const limiterFor = (windowMs) => {
    if (windowMs !== limiterWindow) {
      limiter = new RateLimiter(windowMs);
      limiterWindow = windowMs;
    }
    return limiter;
  };

  api.on("tool_call", async (event, ctx) => {
    const config = readDriftConfig(ctx);
    if (!config.classifier || !ctx.hasUI || isNight(new Date(now()), config.night))
      return undefined;
    const candidate = candidateOp(event.toolName, event.input ?? {});
    if (candidate === undefined || !limiterFor(config.rateLimitMs).allow("classifier", now()))
      return undefined;
    const result = await ctx.cheapQuery({
      prompt: buildPrompt(recentContext(ctx), candidate),
      system:
        "Decide whether this action needs a user clarification first. Be conservative. Reply only JSON with needQuestion boolean and question string.",
    });
    const decision = result.status === "ok" ? parseDecision(result.text) : undefined;
    if (decision === undefined || !decision.needQuestion || decision.question.trim() === "")
      return undefined;
    return {
      block: true,
      reason:
        `ask-before-assume: before \`${candidate.label}\`, clarify with user first — ${decision.question.trim()} ` +
        "Ask this (do not guess); proceed only once answer is known, or assumption is safe.",
    };
  });

  api.on("tool_result", (event, ctx) => {
    const config = readDriftConfig(ctx);
    if (!config.detour) return undefined;
    const input = event.input ?? {};
    if (classifyTool(event.toolName, input) === "reset" && event.isError === true) return undefined;
    const effect = counter.record(event.toolName, input);
    if (effect !== "increment") {
      if (effect === "reset") limiterFor(config.rateLimitMs).reset("detour");
      return undefined;
    }
    if (
      !counter.crossed(config.detourThreshold) ||
      isNight(new Date(now()), config.night) ||
      !limiterFor(config.rateLimitMs).allow("detour", now())
    )
      return undefined;
    const content = Array.isArray(event.content) ? event.content : [];
    return { content: [...content, { type: "text", text: detourNudge(counter.value) }] };
  });
}

export default function drift(api) {
  registerDrift(api);
}
