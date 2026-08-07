import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export const DEFAULT_SCOPE_CONFIG = Object.freeze({
  readBeforeEdit: true,
  scopeGuard: true,
  blastRadius: true,
  maxFiles: 4,
  maxLines: 150,
  night: { start: 22, end: 7 },
  rateLimitMs: 60_000,
});

const SCOPE_FLAG_TYPE = "sypi.scope.flag";
const SCOPE_GATE_TYPE = "sypi.scope.gate";
const GOAL_ENTRY_TYPE = "sypi.goal";
const DOING_STATUSES = new Set([
  "doing",
  "in_progress",
  "in-progress",
  "in progress",
  "active",
  "wip",
]);
const TASK_FILE = /^[A-Za-z][A-Za-z0-9]*-\d+\.md$/;
const PATH_TOKEN = /(?:\.\/)?(?:[\w@.-]+\/)+[\w@.*-]+/g;

function asRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}

function positiveInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function nightWindow(value) {
  const record = asRecord(value);
  const start = record?.start;
  const end = record?.end;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return undefined;
  // Out-of-range hours would leave `isNight` permanently false, silently
  // disabling quiet hours instead of falling back to the default window.
  return start >= 0 && start <= 23 && end >= 0 && end <= 23 ? { start, end } : undefined;
}

export function readScopeConfig(ctx) {
  const raw = asRecord(ctx.readScopedSettings("scope"));
  const night = raw?.night === false ? false : nightWindow(raw?.night);
  return {
    readBeforeEdit:
      typeof raw?.readBeforeEdit === "boolean"
        ? raw.readBeforeEdit
        : DEFAULT_SCOPE_CONFIG.readBeforeEdit,
    scopeGuard:
      typeof raw?.scopeGuard === "boolean" ? raw.scopeGuard : DEFAULT_SCOPE_CONFIG.scopeGuard,
    blastRadius:
      typeof raw?.blastRadius === "boolean" ? raw.blastRadius : DEFAULT_SCOPE_CONFIG.blastRadius,
    maxFiles: positiveInteger(raw?.maxFiles) ?? DEFAULT_SCOPE_CONFIG.maxFiles,
    maxLines: positiveInteger(raw?.maxLines) ?? DEFAULT_SCOPE_CONFIG.maxLines,
    night: night ?? DEFAULT_SCOPE_CONFIG.night,
    rateLimitMs: positiveInteger(raw?.rateLimitMs) ?? DEFAULT_SCOPE_CONFIG.rateLimitMs,
  };
}

function absPath(file, cwd) {
  return isAbsolute(file) ? file : join(cwd, file);
}

function pathArg(input) {
  for (const key of ["path", "file", "filePath"]) {
    const value = input[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return undefined;
}

function touchedPaths(toolName, input) {
  const one = pathArg(input);
  if (["write", "edit", "apply_patch", "ast_edit"].includes(toolName) && one !== undefined)
    return [one];
  if (toolName === "apply_patch" && typeof input.patch === "string") {
    return [...input.patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map(
      (match) => match[1],
    );
  }
  const paths = input.paths;
  return Array.isArray(paths) && paths.every((path) => typeof path === "string") ? paths : [];
}

function changedLines(input) {
  if (typeof input.patch === "string") {
    return input.patch.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++"))
      .length;
  }
  for (const key of ["content", "newText", "diff"]) {
    const value = input[key];
    if (typeof value === "string") return value.split("\n").length;
  }
  return 1;
}

function renderFingerprint(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
  if (Array.isArray(value)) return `[${value.map(renderFingerprint).join(",")}]`;
  return `{${Object.entries(value)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([key, member]) => `${JSON.stringify(key)}:${renderFingerprint(member)}`)
    .join(",")}}`;
}

function callFingerprint(toolName, input) {
  return `${toolName}\u0000${renderFingerprint(input)}`;
}

function cleanToken(token) {
  const trimmed = token.replace(/^[`'"([]+/, "").replace(/[`'".,;:)\]]+$/, "");
  return trimmed.startsWith("./") ? trimmed.slice(2) : trimmed;
}

export function extractPathTokens(text) {
  return (text.match(PATH_TOKEN) ?? []).map(cleanToken).filter((token) => token !== "");
}

function goalPaths(entries) {
  let goal;
  for (const entry of entries) {
    const record = asRecord(entry);
    if (record?.customType !== GOAL_ENTRY_TYPE) continue;
    const candidate = asRecord(record.data)?.goal;
    goal = candidate === null ? undefined : asRecord(candidate);
  }
  return goal === undefined
    ? []
    : extractPathTokens(
        `${typeof goal.text === "string" ? goal.text : ""}\n${typeof goal.criteria === "string" ? goal.criteria : ""}`,
      );
}

function taskStatus(text) {
  if (!text.startsWith("---\n")) return undefined;
  const end = text.indexOf("\n---\n", 3);
  const match = end < 0 ? undefined : /^\s*status:\s*(.+?)\s*$/m.exec(text.slice(0, end));
  return match?.[1]
    ?.replace(/^["']|["']$/g, "")
    .trim()
    .toLowerCase();
}

function tasksAt(cwd) {
  let root = resolve(cwd);
  for (;;) {
    const config = join(root, ".ordna", "config.yaml");
    if (existsSync(config)) {
      try {
        const match = /^\s*tasksDir:\s*(.+?)\s*$/m.exec(readFileSync(config, "utf8"));
        const configured = match?.[1]?.replace(/^["']|["']$/g, "").trim();
        return {
          root,
          directory: join(
            root,
            configured === "" || configured === undefined ? "tasks" : configured,
          ),
        };
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        return { root, directory: join(root, "tasks") };
      }
    }
    const directory = join(root, "tasks");
    if (existsSync(directory)) return { root, directory };
    const parent = dirname(root);
    if (parent === root) return undefined;
    root = parent;
  }
}

export function readAllowedPaths(cwd, entries) {
  const tasks = tasksAt(cwd);
  const allowed = new Set(goalPaths(entries));
  if (tasks === undefined) return { root: resolve(cwd), allowed };
  try {
    for (const name of readdirSync(tasks.directory)) {
      if (!TASK_FILE.test(name)) continue;
      const text = readFileSync(join(tasks.directory, name), "utf8");
      if (!DOING_STATUSES.has(taskStatus(text))) continue;
      for (const token of extractPathTokens(text)) allowed.add(token);
    }
  } catch (error) {
    // The guard is advisory: an unreadable tasks directory degrades to the
    // goal paths already gathered rather than blocking every edit.
    if (!(error instanceof Error)) throw error;
  }
  return { root: tasks.root, allowed };
}

function matchesEntry(relPath, entry) {
  const target = entry.startsWith("./") ? entry.slice(2) : entry;
  if (target.includes("*")) {
    const pattern = target
      .split(/(\*\*|\*)/)
      .map((part) =>
        part === "**" ? ".*" : part === "*" ? "[^/]*" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      )
      .join("");
    return new RegExp(`^${pattern}$`).test(relPath);
  }
  return relPath === target || relPath.startsWith(target.endsWith("/") ? target : `${target}/`);
}

export function inScope(relPath, allowed) {
  if (allowed.size === 0) return true;
  const normalized = relPath.startsWith("./") ? relPath.slice(2) : relPath;
  return [...allowed].some((entry) => matchesEntry(normalized, entry));
}

export function isNight(now, window) {
  if (window === false || window.start === window.end) return false;
  const hour = now.getHours();
  return window.start < window.end
    ? hour >= window.start && hour < window.end
    : hour >= window.start || hour < window.end;
}

export class RateLimiter {
  constructor(windowMs) {
    this.windowMs = windowMs;
    this.last = new Map();
  }
  allow(key, now) {
    const previous = this.last.get(key);
    if (previous !== undefined && now - previous < this.windowMs) return false;
    this.last.set(key, now);
    return true;
  }
}

export function registerScope(api, deps = {}) {
  const exists = deps.exists ?? existsSync;
  const now = deps.now ?? (() => Date.now());
  const known = new Set();
  const fullyRead = new Set();
  const acknowledged = new Map();
  const dirty = new Set();
  let limiterWindow = DEFAULT_SCOPE_CONFIG.rateLimitMs;
  let limiter = new RateLimiter(limiterWindow);
  api.on("tool_call", async (event, ctx) => {
    const { toolName, input } = event;
    const cwd = ctx.cwd;
    if (toolName === "read") {
      const path = pathArg(input);
      if (path !== undefined) {
        const absolute = absPath(path, cwd);
        known.add(absolute);
        if (input.offset === undefined && input.limit === undefined) fullyRead.add(absolute);
      }
      return undefined;
    }
    const touched = touchedPaths(toolName, input);
    if (touched.length === 0) return undefined;
    const config = readScopeConfig(ctx);
    const absolute = touched.map((path) => absPath(path, cwd));
    if (config.readBeforeEdit) {
      const unread = absolute.filter((path) => exists(path) && !known.has(path));
      if (unread.length > 0) {
        const rels = unread.map((path) => relative(cwd, path) || path);
        return {
          block: true,
          reason: `read-before-edit: ${rels.join(", ")} must be read this session before editing; use the read tool first, then edit.`,
        };
      }
    }
    if (
      config.blastRadius &&
      (touched.length > config.maxFiles || changedLines(input) > config.maxLines) &&
      !(toolName === "write" && absolute.every((path) => dirty.has(path)))
    ) {
      const fingerprint = `${touched.toSorted((left, right) => left.localeCompare(right)).join("\u0000")}\u0000${callFingerprint(toolName, input)}`;
      if (!acknowledged.has(fingerprint)) {
        const summary = `${touched.length} files, about ${changedLines(input)} lines`;
        const repeat = absolute.every((path) => exists(path) && fullyRead.has(path));
        const reason = repeat
          ? `scope gate: large batch (${summary}); every file was read, repeat this exact change to proceed deliberately`
          : `scope gate: large batch (${summary}); split it into smaller verifiable edits or repeat exactly to proceed deliberately`;
        acknowledged.set(fingerprint, reason);
        return { block: true, reason };
      }
      api.sendMessage({
        customType: SCOPE_GATE_TYPE,
        content: `scope gate: advisory override after one identical rejection — ${acknowledged.get(fingerprint)}`,
        display: true,
        details: undefined,
      });
    }
    for (const path of absolute) known.add(path);
    if (toolName === "write") for (const path of absolute) dirty.delete(path);
    if (["edit", "ast_edit", "apply_patch"].includes(toolName))
      for (const path of absolute) dirty.add(path);
    if (config.scopeGuard) {
      const { root, allowed } = readAllowedPaths(cwd, ctx.sessionManager.getEntries());
      const outOfScope = absolute
        .map((path) => relative(root, path) || path)
        .filter((path) => !inScope(path, allowed));
      if (outOfScope.length > 0 && !isNight(new Date(now()), config.night)) {
        if (config.rateLimitMs !== limiterWindow) {
          limiter = new RateLimiter(config.rateLimitMs);
          limiterWindow = config.rateLimitMs;
        }
        const fresh = outOfScope.filter((path) => limiter.allow(`scope:${path}`, now()));
        if (fresh.length > 0)
          api.sendMessage({
            customType: SCOPE_FLAG_TYPE,
            content: `scope guard: ${fresh.join(", ")} outside the declared task scope; keep the change surgical or carry on if intended`,
            display: true,
            details: undefined,
          });
      }
    }
    return undefined;
  });
}

export default function scope(api) {
  registerScope(api);
}
