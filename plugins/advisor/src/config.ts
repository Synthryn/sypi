/** What the user sets under Settings → Package settings for `advisor`; every field is optional. */
export interface Settings {
  /** The child role bound to this package in `hostChildWork.roles`; it names the advisor model. */
  readonly role: string;
  /** Auto mode before the session has been switched with /advisor on or off. */
  readonly auto: boolean;
  /** Auto mode asks for a consult after this many tool calls without one. */
  readonly autoAfterToolCalls: number;
  /** `hold` refuses the first risky call of a turn until a consult happened; `nudge` only asks. */
  readonly riskyEdits: "hold" | "nudge" | "off";
  /** Regular expressions tested against "<kind> <target>", e.g. "write src/auth/login.ts". */
  readonly riskyPatterns: readonly string[];
  /** When auto mode asks for a consult: after N tool calls, at the start of each turn, or of every Nth turn. */
  readonly cadence: "tool-calls" | "turn" | "every-n-turns";
  /** With `every-n-turns`, the turn period (the first turn of each period asks). */
  readonly everyN: number;
  /** `agent-end` has the advisor review each turn that used tools, when the agent is about to stop. */
  readonly reviewMode: "off" | "agent-end";
  /** Early turns of a session the agent-end review skips. */
  readonly immuneTurns: number;
  /** Lowest review severity that sends the agent back to work; `never` only shows the review. */
  readonly continueSeverity: "never" | "concern" | "serious";
  /** Lines of advice the card shows before "… more"; 0 shows all of it. */
  readonly collapsedLines: number;
  /** Drop a pending reminder once a consult has happened since it was queued. */
  readonly evictStale: boolean;
  /** Most reminders added to one model request. */
  readonly maxNotes: number;
  readonly maxConsultsPerTurn: number;
  /** Estimated tokens (4 bytes each) one session may spend on consults, question and advice. */
  readonly tokenBudget: number;
  readonly recentMessages: number;
  readonly summaryBytes: number;
  readonly diffBytes: number;
}

const DEFAULT_RISKY: readonly string[] = [
  "^(edit|write) .*(\\.env|lock|migrat|auth|secret|credential|Dockerfile|\\.github/|\\.sql$)",
  "^command .*(\\brm +-\\w*[rf]|git +(push|reset +--hard|clean|rebase)|drop +table|\\bsudo\\b|chmod +-R|\\bmkfs|\\bdd +if=)",
];

export const DEFAULTS: Settings = {
  role: "advisor",
  auto: false,
  autoAfterToolCalls: 8,
  cadence: "tool-calls",
  everyN: 3,
  reviewMode: "off",
  immuneTurns: 3,
  continueSeverity: "concern",
  collapsedLines: 0,
  evictStale: true,
  maxNotes: 1,
  riskyEdits: "hold",
  riskyPatterns: DEFAULT_RISKY,
  maxConsultsPerTurn: 2,
  tokenBudget: 60_000,
  recentMessages: 6,
  summaryBytes: 12_000,
  diffBytes: 6_000,
};

const bad = (what: string): never => {
  throw new Error(`Invalid advisor settings: ${what}`);
};
const whole = (value: unknown, name: string, min: number, max: number): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max
    ? value
    : bad(`${name} must be a whole number from ${min} to ${max}`);

/** `null`/absent means all defaults; anything unknown or out of range is refused, never guessed. */
export function settings(value: unknown): Settings {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) return bad("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!(key in DEFAULTS)) bad(`unknown setting "${key}"`);
  const pick = <K extends keyof Settings>(key: K, read: (v: unknown) => Settings[K]) =>
    input[key] === undefined ? DEFAULTS[key] : read(input[key]);
  return {
    role: pick("role", (v) =>
      typeof v === "string" && /^[A-Za-z0-9._-]{1,64}$/u.test(v)
        ? v
        : bad("role must be a role id"),
    ),
    auto: pick("auto", (v) => (typeof v === "boolean" ? v : bad("auto must be true or false"))),
    autoAfterToolCalls: pick("autoAfterToolCalls", (v) => whole(v, "autoAfterToolCalls", 1, 200)),
    cadence: pick("cadence", (v) =>
      v === "tool-calls" || v === "turn" || v === "every-n-turns"
        ? v
        : bad("cadence is tool-calls, turn or every-n-turns"),
    ),
    everyN: pick("everyN", (v) => whole(v, "everyN", 1, 50)),
    reviewMode: pick("reviewMode", (v) =>
      v === "off" || v === "agent-end" ? v : bad("reviewMode is off or agent-end"),
    ),
    immuneTurns: pick("immuneTurns", (v) => whole(v, "immuneTurns", 0, 50)),
    continueSeverity: pick("continueSeverity", (v) =>
      v === "never" || v === "concern" || v === "serious"
        ? v
        : bad("continueSeverity is never, concern or serious"),
    ),
    collapsedLines: pick("collapsedLines", (v) => whole(v, "collapsedLines", 0, 40)),
    evictStale: pick("evictStale", (v) =>
      typeof v === "boolean" ? v : bad("evictStale must be true or false"),
    ),
    maxNotes: pick("maxNotes", (v) => whole(v, "maxNotes", 1, 5)),
    riskyEdits: pick("riskyEdits", (v) =>
      v === "hold" || v === "nudge" || v === "off" ? v : bad("riskyEdits is hold, nudge or off"),
    ),
    riskyPatterns: pick("riskyPatterns", (v) => {
      if (!Array.isArray(v) || v.length > 32) return bad("riskyPatterns must be a short list");
      for (const source of v) {
        if (typeof source !== "string" || source.length === 0 || source.length > 200)
          bad("each risky pattern is a short regular expression");
        try {
          RegExp(String(source), "iu").test("");
        } catch {
          bad(`"${String(source)}" is not a regular expression`);
        }
      }
      return v as string[];
    }),
    maxConsultsPerTurn: pick("maxConsultsPerTurn", (v) => whole(v, "maxConsultsPerTurn", 1, 20)),
    tokenBudget: pick("tokenBudget", (v) => whole(v, "tokenBudget", 1_000, 5_000_000)),
    recentMessages: pick("recentMessages", (v) => whole(v, "recentMessages", 1, 30)),
    summaryBytes: pick("summaryBytes", (v) => whole(v, "summaryBytes", 2_000, 60_000)),
    diffBytes: pick("diffBytes", (v) => whole(v, "diffBytes", 0, 30_000)),
  };
}

/** Compiled once per call; settings are already validated. */
export const risky = (config: Settings, label: string): boolean =>
  config.riskyPatterns.some((source) => new RegExp(source, "iu").test(label));

export const tokens = (text: string): number => Math.ceil(Buffer.byteLength(text) / 4);
