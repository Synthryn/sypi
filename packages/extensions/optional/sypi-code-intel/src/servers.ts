import type { ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";

export interface LanguageServer {
  /** Pool key: files sharing a key share one server process (e.g. TS + JS). */
  key: string;
  command: string;
  args: string[];
  languageId: string;
}

interface ServerSpec {
  key: string;
  languageId: string;
  command: string;
  args: string[];
  /**
   * Profile key this server reads its launch command from
   * (`profile.codeIntel.servers[<lang>]`). TS and JS share one (`typescript`),
   * matching their shared server + env var.
   */
  lang: string;
  /** Env var overriding the command (so a user can point at their own binary). */
  env?: string;
}

/**
 * Built-in servers, resolved on demand from a file's extension. TS/JS is the
 * baseline; the rest attach only when a matching file is touched, so a non-TS
 * repo isn't boxed out yet nothing beyond the TS server is required to be present.
 */
const BUILTIN_SERVERS: Array<{ extensions: string[]; spec: ServerSpec }> = [
  {
    extensions: [".ts", ".tsx", ".mts", ".cts"],
    spec: {
      key: "typescript",
      languageId: "typescript",
      lang: "typescript",
      command: "typescript-language-server",
      args: ["--stdio"],
      env: "SYPI_TS_LSP",
    },
  },
  {
    extensions: [".js", ".jsx", ".mjs", ".cjs"],
    spec: {
      key: "typescript",
      languageId: "javascript",
      lang: "typescript",
      command: "typescript-language-server",
      args: ["--stdio"],
      env: "SYPI_TS_LSP",
    },
  },
  {
    extensions: [".py", ".pyi"],
    spec: {
      key: "pyright",
      languageId: "python",
      lang: "python",
      command: "pyright-langserver",
      args: ["--stdio"],
      env: "SYPI_PY_LSP",
    },
  },
  {
    extensions: [".rs"],
    spec: {
      key: "rust-analyzer",
      languageId: "rust",
      lang: "rust",
      command: "rust-analyzer",
      args: [],
      env: "SYPI_RUST_LSP",
    },
  },
  {
    extensions: [".go"],
    spec: {
      key: "gopls",
      languageId: "go",
      lang: "go",
      command: "gopls",
      args: [],
      env: "SYPI_GO_LSP",
    },
  },
];

interface ServerOverride {
  command: string;
  args?: string[];
  languageId?: string;
  key?: string;
}

/**
 * Parse SYPI_LSP_SERVERS — a JSON map of `{ ".ext": { command, args?,
 * languageId?, key? } }` — so any language server can be wired without a code
 * change. Malformed entries are skipped rather than trusted.
 */
function parseOverrides(raw: string | undefined): Record<string, ServerOverride> {
  if (raw === undefined || raw === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null) return {};
  const out: Record<string, ServerOverride> = {};
  for (const [ext, value] of Object.entries(parsed)) {
    if (typeof value !== "object" || value === null) continue;
    const record = value as Record<string, unknown>;
    const command = record["command"];
    if (typeof command !== "string" || command === "") continue;
    const override: ServerOverride = { command };
    const args = record["args"];
    if (Array.isArray(args) && args.every((arg): arg is string => typeof arg === "string")) {
      override.args = args;
    }
    const languageId = record["languageId"];
    if (typeof languageId === "string") override.languageId = languageId;
    const key = record["key"];
    if (typeof key === "string") override.key = key;
    out[ext.startsWith(".") ? ext : `.${ext}`] = override;
  }
  return out;
}

function extensionOf(path: string): string {
  const slash = path.lastIndexOf("/");
  const base = slash === -1 ? path : path.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot);
}

/**
 * The `codeIntel` profile block. `servers` maps a language name (built-ins:
 * `typescript` — covers JS too — `python`, `rust`, `go`) or a bare file
 * extension (`.vue`, for a language without a built-in) to a launch command
 * string (`"cmd --arg"`, split on whitespace).
 */
export interface CodeIntelConfig {
  servers: Record<string, string>;
}

const CODE_INTEL_DEFAULTS: CodeIntelConfig = { servers: {} };
const warnedConfigKeys = new Set<string>();

/** Accept only a plain map of non-empty string → non-empty string; else reject (→ warn + default). */
function coerceServers(raw: unknown): Record<string, string> | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== "string" || value === "") return undefined;
    out[key] = value;
  }
  return out;
}

/**
 * Coerce a raw `codeIntel` profile block into the typed config. `onBadKey`
 * surfaces a one-shot warning for a malformed `servers` value; never throws,
 * falling back to an empty map on a missing or invalid block.
 */
export function resolveCodeIntelConfig(
  block: unknown,
  onBadKey?: (message: string, key: string) => void,
): CodeIntelConfig {
  if (block === undefined) return { servers: {} };
  if (typeof block !== "object" || block === null || Array.isArray(block)) return { servers: {} };
  const raw = (block as Record<string, unknown>)["servers"];
  if (raw === undefined) return { servers: {} };
  const servers = coerceServers(raw);
  if (servers !== undefined) return { servers };
  if (!warnedConfigKeys.has("servers")) {
    warnedConfigKeys.add("servers");
    onBadKey?.(
      "codeIntel.servers must be a map of non-empty command strings; using default",
      "servers",
    );
  }
  return { ...CODE_INTEL_DEFAULTS, servers: {} };
}

export function resetCodeIntelConfigWarnings(): void {
  warnedConfigKeys.clear();
}

/** Read the host-resolved `codeIntel` settings block. */
export function readCodeIntelConfig(
  ctx: Pick<ExtensionContext, "readScopedSettings">,
  onBadKey?: (message: string, key: string) => void,
): CodeIntelConfig {
  return resolveCodeIntelConfig(ctx.readScopedSettings("codeIntel"), onBadKey);
}

/** Split a launch command string into command + args; undefined if it has no command. */
function parseCommandString(value: string): { command: string; args: string[] } | undefined {
  const parts = value.trim().split(/\s+/);
  const command = parts[0];
  if (command === undefined || command === "") return undefined;
  return { command, args: parts.slice(1) };
}

/**
 * Resolve the language server for a file. Precedence, high to low: the
 * `SYPI_LSP_SERVERS` env registry → per-language env var → the profile
 * `servers` launch command → the built-in default.
 */
export function serverFor(
  path: string,
  servers: Record<string, string>,
): LanguageServer | undefined {
  const ext = extensionOf(path);
  if (ext === "") return undefined;
  const override = parseOverrides(process.env["SYPI_LSP_SERVERS"])[ext];
  if (override !== undefined) {
    return {
      key: override.key ?? override.command,
      command: override.command,
      args: override.args ?? [],
      languageId: override.languageId ?? "plaintext",
    };
  }
  const builtin = BUILTIN_SERVERS.find((entry) => entry.extensions.includes(ext));
  if (builtin !== undefined) {
    const { spec } = builtin;
    let command = spec.command;
    let args = spec.args;
    const profileCommand = servers[spec.lang];
    if (profileCommand !== undefined) {
      const parsed = parseCommandString(profileCommand);
      if (parsed !== undefined) {
        command = parsed.command;
        args = parsed.args;
      }
    }
    // The per-language env var still overrides the binary only (args are kept),
    // so existing SYPI_*_LSP setups behave exactly as before.
    const envCommand = spec.env !== undefined ? process.env[spec.env] : undefined;
    if (envCommand !== undefined) command = envCommand;
    return { key: spec.key, command, args, languageId: spec.languageId };
  }
  const custom = servers[ext];
  if (custom !== undefined) {
    const parsed = parseCommandString(custom);
    if (parsed !== undefined) {
      return {
        key: parsed.command,
        command: parsed.command,
        args: parsed.args,
        languageId: "plaintext",
      };
    }
  }
  return undefined;
}
