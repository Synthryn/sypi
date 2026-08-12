import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Type } from "typebox";
import { extensionStateDir } from "@synthryn/sypi-coding-agent/extension-api";

const DAY_MS = 86_400_000;
const DEFAULT_TTL_DAYS = 7;
const CONTEXT_MARKER = "<scratch-workspace";

function scratchRoot() {
  return extensionStateDir("scratch");
}

function safeSessionSegment(session) {
  const safe = basename(session).replace(/[^a-zA-Z0-9._-]/g, "_");
  return safe === "" || safe === "." || safe === ".." ? "default" : safe;
}

export function scratchDir(session) {
  const directory = join(scratchRoot(), safeSessionSegment(session));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return directory;
}

export function sweepScratch(maxAgeDays, options = {}) {
  if (!Number.isFinite(maxAgeDays) || maxAgeDays <= 0) return [];
  const root = scratchRoot();
  const now = options.now ?? Date.now();
  let names;
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  const removed = [];
  for (const name of names) {
    if (name === options.exclude) continue;
    const entry = join(root, name);
    try {
      const stat = lstatSync(entry);
      if (!stat.isDirectory() || now - stat.mtimeMs <= maxAgeDays * DAY_MS) continue;
      rmSync(entry, { recursive: true, force: true });
      removed.push(name);
    } catch {
      // A vanished, unreadable, or linked entry stays untouched.
    }
  }
  return removed;
}

function envTtlDays() {
  const raw = process.env["SYPI_SCRATCH_TTL_DAYS"];
  if (raw === undefined || raw === "") return undefined;
  const days = Number(raw);
  return Number.isFinite(days) && days > 0 ? days : undefined;
}

function settingTtlDays(ctx) {
  const value = ctx.readScopedSettings("scratch")?.ttlDays;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function ttlDays(ctx) {
  return envTtlDays() ?? settingTtlDays(ctx) ?? DEFAULT_TTL_DAYS;
}

function settingKeepOnExit(ctx) {
  const value = ctx?.readScopedSettings("scratch")?.keepOnExit;
  return typeof value === "boolean" ? value : false;
}

export function keepOnExit(ctx) {
  const raw = process.env["SYPI_SCRATCH_KEEP"];
  if (raw !== undefined && raw !== "") return raw === "1" || raw === "true";
  return settingKeepOnExit(ctx);
}

export function sessionKey(ctx) {
  const sessionManager = ctx.sessionManager;
  if (typeof sessionManager.getSessionId === "function") {
    const id = sessionManager.getSessionId();
    if (typeof id === "string" && id !== "") return id;
  }
  const file = sessionManager.getSessionFile();
  if (typeof file === "string" && file !== "") return basename(file).replace(/\.jsonl$/, "");
  return "default";
}

export function resolveInDir(baseDir, name) {
  const target = resolve(baseDir, name);
  const rel = relative(baseDir, target);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
  return target;
}

const parameters = Type.Object({
  op: Type.Union([
    Type.Literal("path"),
    Type.Literal("write"),
    Type.Literal("read"),
    Type.Literal("list"),
    Type.Literal("clear"),
  ]),
  name: Type.Optional(Type.String({ description: "file name relative to scratch directory" })),
  content: Type.Optional(Type.String({ description: "file content for op:write" })),
});

function ok(text) {
  return { content: [{ type: "text", text }], details: undefined };
}

function fail(text) {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}

function listDir(directory) {
  try {
    const entries = readdirSync(directory, { withFileTypes: true });
    if (entries.length === 0) return "(empty)";
    return entries
      .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
      .toSorted((left, right) => left.localeCompare(right))
      .join("\n");
  } catch {
    return "(empty)";
  }
}

function runOp(directory, params) {
  switch (params.op) {
    case "path":
      return ok(directory);
    case "list":
      return ok(listDir(directory));
    case "clear":
      rmSync(directory, { recursive: true, force: true });
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      return ok(`cleared ${directory}`);
    case "write": {
      if (params.name === undefined || params.name === "") return fail("op:write requires name");
      if (params.content === undefined) return fail("op:write requires content");
      const target = resolveInDir(directory, params.name);
      if (target === undefined)
        return fail(`refused: name escapes scratch directory: ${params.name}`);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, params.content);
      return ok(`wrote ${target} (${params.content.length} bytes)`);
    }
    case "read": {
      if (params.name === undefined || params.name === "") return fail("op:read requires name");
      const target = resolveInDir(directory, params.name);
      if (target === undefined)
        return fail(`refused: name escapes scratch directory: ${params.name}`);
      try {
        return ok(readFileSync(target, "utf8"));
      } catch {
        return fail(`not found: ${params.name}`);
      }
    }
    default:
      return fail(`unknown op: ${params.op}`);
  }
}

function containsMarker(content) {
  if (typeof content === "string") return content.includes(CONTEXT_MARKER);
  return (
    Array.isArray(content) &&
    content.some(
      (part) =>
        typeof part === "object" &&
        part !== null &&
        typeof part.text === "string" &&
        part.text.includes(CONTEXT_MARKER),
    )
  );
}

export function scratchContextMessage(directory) {
  return (
    `<scratch-workspace path="${directory}">\n` +
    "Throwaway workspace outside any repo for intermediate/scratch files. " +
    "Read/Write/Bash freely here, or use scratch (op: path|write|read|list|clear). " +
    "Wiped when this session ends.\n</scratch-workspace>"
  );
}

function registerSettings(api) {
  if (typeof api.registerSettingsRow !== "function") return;
  const readSettings = (name) => api.readRegistrationScopedSettings(name);
  const currentTtl = () => String(ttlDays({ readScopedSettings: readSettings }));
  api.registerSettingsRow({
    id: "extension-scratch-ttl",
    tab: "files",
    group: "scratch workspace",
    label: "scratch retention",
    description: "days to retain inactive scratch workspaces before sweeping them",
    currentValue: currentTtl,
    values: [...new Set(["1", "3", "7", "14", "30", currentTtl()])],
    change: (value, ctx) => {
      const days = Number(value);
      if (Number.isFinite(days) && days > 0) {
        ctx.updateScopedSettings("scratch", (current) => ({ ...current, ttlDays: days }));
      }
    },
  });
  api.registerSettingsRow({
    id: "extension-scratch-keep",
    tab: "files",
    group: "scratch workspace",
    label: "keep workspace on exit",
    description:
      "keep the current scratch workspace after shutdown; SYPI_SCRATCH_KEEP overrides it",
    currentValue: () => String(keepOnExit({ readScopedSettings: readSettings })),
    values: ["true", "false"],
    change: (value, ctx) => {
      if (value === "true" || value === "false") {
        ctx.updateScopedSettings("scratch", (current) => ({
          ...current,
          keepOnExit: value === "true",
        }));
      }
    },
  });
}

export default function scratch(api) {
  registerSettings(api);
  api.registerTool({
    name: "scratch",
    label: "Scratch",
    description:
      "Per-session throwaway workspace outside any repo with escape-safe file operations.",
    parameters,
    execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      return Promise.resolve(runOp(scratchDir(sessionKey(ctx)), params));
    },
  });

  api.on("context", async (event, ctx) => {
    if (event.messages.some((message) => "content" in message && containsMarker(message.content))) {
      return undefined;
    }
    const directory = scratchDir(sessionKey(ctx));
    return {
      messages: [
        { role: "user", content: scratchContextMessage(directory), timestamp: Date.now() },
        ...event.messages,
      ],
    };
  });

  api.on("session_start", async (_event, ctx) => {
    const current = basename(scratchDir(sessionKey(ctx)));
    sweepScratch(ttlDays(ctx), { exclude: current });
    return undefined;
  });

  api.on("session_shutdown", async (_event, ctx) => {
    if (!keepOnExit(ctx)) rmSync(scratchDir(sessionKey(ctx)), { recursive: true, force: true });
    return undefined;
  });
}
