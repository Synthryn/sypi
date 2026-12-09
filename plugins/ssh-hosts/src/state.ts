/** What the plugin keeps per profile: added hosts, per-host approval, usage and limits. */
export interface Settings {
  /** ssh executable; a bare name is looked up on a fixed system path. */
  sshPath: string;
  /** scp executable for file transfers; same lookup as sshPath. */
  scpPath: string;
  /** Alternate ssh config file; empty means ~/.ssh/config. */
  configPath: string;
  /** Agent socket handed to ssh (the plugin does not inherit the shell environment); empty means none. */
  agentSocket: string;
  /** The user allowed ssh to use the agent socket the host offered (off until they say so). */
  useAgent: boolean;
  /** Reuse one connection per host for a minute (ControlMaster), on by default. */
  multiplexing: boolean;
  connectTimeout: number;
  execTimeout: number;
  maxTimeout: number;
  maxOutput: number;
  /** Largest file ssh.upload / ssh.download move, in MiB. */
  maxTransferMb: number;
}
export interface AddedHost {
  alias: string;
  destination: string;
  port: number | null;
}
export interface Approval {
  at: number;
  /** The target the user approved; a changed target needs a fresh approval. */
  target: string;
}
export interface Usage {
  at: number;
  exitCode: number | null;
}
interface Reach {
  at: number;
  ok: boolean;
  ms: number;
  note: string;
}
export interface Activity {
  at: number;
  alias: string;
  tool: string;
  command: string;
  durationMs: number;
  exitCode: number | null;
}
export interface State {
  schemaVersion: 1;
  added: AddedHost[];
  approved: Record<string, Approval>;
  usage: Record<string, Usage>;
  reach: Record<string, Reach>;
  recent: Activity[];
  settings: Settings;
}

export const MAX_ADDED = 64;
export const MAX_RECENT = 6;
export const ALIAS = /^[A-Za-z0-9_][A-Za-z0-9._@-]{0,127}$/u;
const STATE_BYTES = 48000;

export const DEFAULT_SETTINGS: Settings = {
  sshPath: "ssh",
  scpPath: "scp",
  configPath: "",
  agentSocket: "",
  useAgent: false,
  multiplexing: true,
  connectTimeout: 10,
  execTimeout: 30,
  maxTimeout: 300,
  maxOutput: 16000,
  maxTransferMb: 10,
};
type Spec =
  | { kind: "text"; max: number }
  | { kind: "int"; min: number; max: number }
  | { kind: "flag" };
const SETTING_SPECS: Record<keyof Settings, Spec> = {
  sshPath: { kind: "text", max: 1024 },
  scpPath: { kind: "text", max: 1024 },
  configPath: { kind: "text", max: 1024 },
  agentSocket: { kind: "text", max: 1024 },
  useAgent: { kind: "flag" },
  multiplexing: { kind: "flag" },
  connectTimeout: { kind: "int", min: 1, max: 120 },
  execTimeout: { kind: "int", min: 1, max: 600 },
  maxTimeout: { kind: "int", min: 1, max: 600 },
  maxOutput: { kind: "int", min: 1000, max: 20000 },
  maxTransferMb: { kind: "int", min: 1, max: 1024 },
};
export const SETTING_NAMES = Object.keys(SETTING_SPECS) as (keyof Settings)[];

export function emptyState(): State {
  return {
    schemaVersion: 1,
    added: [],
    approved: {},
    usage: {},
    reach: {},
    recent: [],
    settings: { ...DEFAULT_SETTINGS },
  };
}

/** Parses `<name> <value>` (value may be empty for text settings, meaning "reset"). */
export function applySetting(settings: Settings, line: string): Settings {
  const match = /^(\S+)(?:\s+(.*))?$/u.exec(line.trim());
  const name = match?.[1];
  if (!name || !SETTING_NAMES.includes(name as keyof Settings))
    throw new Error(`Unknown setting. Use one of: ${SETTING_NAMES.join(", ")}`);
  const key = name as keyof Settings;
  const spec = SETTING_SPECS[key];
  const value = (match?.[2] ?? "").trim();
  if (spec.kind === "flag") {
    if (!/^(on|off)$/iu.test(value)) throw new Error(`${key} must be on or off`);
    return { ...settings, [key]: value.toLowerCase() === "on" };
  }
  if (spec.kind === "text") {
    if (value.length > spec.max || value.includes("\0")) throw new Error(`${key} is too long`);
    return { ...settings, [key]: value === "" ? DEFAULT_SETTINGS[key] : value };
  }
  const number = Number(value);
  if (!/^\d+$/u.test(value) || number < spec.min || number > spec.max)
    throw new Error(`${key} must be a whole number from ${spec.min} to ${spec.max}`);
  return { ...settings, [key]: number };
}

/** The socket ssh gets: one the user typed wins; the host's offer counts only once they allowed it. */
export const agentSocketFor = (settings: Settings, offered: string): string =>
  settings.agentSocket !== "" ? settings.agentSocket : settings.useAgent ? offered : "";

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const code = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) ? value : null;

function mapOf<T>(value: unknown, read: (entry: Record<string, unknown>) => T | undefined) {
  const out: Record<string, T> = {};
  for (const [alias, raw] of Object.entries(record(value))) {
    const entry = read(record(raw));
    if (ALIAS.test(alias) && entry !== undefined) out[alias] = entry;
  }
  return out;
}

/** Tolerant reader: malformed pieces fall back to defaults rather than breaking every tool. */
export function parseState(value: unknown): State {
  const input = record(value);
  const state = emptyState();
  const settings = record(input["settings"]);
  const text = (key: "sshPath" | "scpPath" | "configPath" | "agentSocket"): string => {
    const raw = settings[key];
    const spec = SETTING_SPECS[key];
    return typeof raw === "string" && raw !== "" && spec.kind === "text" && raw.length <= spec.max
      ? raw
      : DEFAULT_SETTINGS[key];
  };
  const whole = (
    key: "connectTimeout" | "execTimeout" | "maxTimeout" | "maxOutput" | "maxTransferMb",
  ): number => {
    const raw = settings[key];
    const spec = SETTING_SPECS[key];
    return typeof raw === "number" &&
      spec.kind === "int" &&
      Number.isInteger(raw) &&
      raw >= spec.min &&
      raw <= spec.max
      ? raw
      : DEFAULT_SETTINGS[key];
  };
  const agent = settings["useAgent"];
  const shared = settings["multiplexing"];
  state.settings = {
    sshPath: text("sshPath"),
    scpPath: text("scpPath"),
    configPath: text("configPath"),
    agentSocket: text("agentSocket"),
    useAgent: typeof agent === "boolean" ? agent : DEFAULT_SETTINGS.useAgent,
    multiplexing: typeof shared === "boolean" ? shared : DEFAULT_SETTINGS.multiplexing,
    connectTimeout: whole("connectTimeout"),
    execTimeout: whole("execTimeout"),
    maxTimeout: whole("maxTimeout"),
    maxOutput: whole("maxOutput"),
    maxTransferMb: whole("maxTransferMb"),
  };
  if (Array.isArray(input["added"]))
    for (const raw of input["added"].slice(0, MAX_ADDED)) {
      const entry = record(raw);
      const port = entry["port"];
      if (
        typeof entry["alias"] === "string" &&
        ALIAS.test(entry["alias"]) &&
        typeof entry["destination"] === "string" &&
        entry["destination"].length <= 300 &&
        !state.added.some((known) => known.alias === entry["alias"])
      )
        state.added.push({
          alias: entry["alias"],
          destination: entry["destination"],
          port: typeof port === "number" && Number.isInteger(port) ? port : null,
        });
    }
  state.approved = mapOf(input["approved"], (e) =>
    num(e["at"]) !== undefined && typeof e["target"] === "string"
      ? { at: e["at"] as number, target: e["target"].slice(0, 300) }
      : undefined,
  );
  state.usage = mapOf(input["usage"], (e) =>
    num(e["at"]) !== undefined
      ? { at: e["at"] as number, exitCode: code(e["exitCode"]) }
      : undefined,
  );
  state.reach = mapOf(input["reach"], (e) =>
    num(e["at"]) !== undefined && num(e["ms"]) !== undefined && typeof e["ok"] === "boolean"
      ? {
          at: e["at"] as number,
          ok: e["ok"],
          ms: e["ms"] as number,
          note: typeof e["note"] === "string" ? e["note"].slice(0, 200) : "",
        }
      : undefined,
  );
  if (Array.isArray(input["recent"]))
    for (const raw of input["recent"].slice(0, MAX_RECENT)) {
      const e = record(raw);
      if (
        num(e["at"]) !== undefined &&
        num(e["durationMs"]) !== undefined &&
        typeof e["alias"] === "string" &&
        typeof e["tool"] === "string" &&
        typeof e["command"] === "string"
      )
        state.recent.push({
          at: e["at"] as number,
          alias: e["alias"],
          tool: e["tool"],
          command: e["command"].slice(0, 160),
          durationMs: e["durationMs"] as number,
          exitCode: code(e["exitCode"]),
        });
    }
  return state;
}

export const omit = <T>(map: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(map).filter(([name]) => name !== key));

export function assertStorable(state: State): void {
  if (Buffer.byteLength(JSON.stringify(state)) > STATE_BYTES)
    throw new Error("SSH host storage full; remove unused hosts");
}
