const CHARS_PER_TOKEN = 4;

// ── view (d): savings leaderboard ────────────────────────────────────────────

export type SavingsScope = "session" | "lifetime";

export interface SavingsSource {
  plugin: string;
  /** Estimated tokens this source has saved (chars/4 for the char-based sources). */
  tokensSaved: number;
  /** Count of savings events (truncations, condensations, proxied commands…). */
  events: number;
  /** True when the number came from a real signal; false when there is none to read. */
  measured: boolean;
  scope: SavingsScope;
  note?: string;
}

export interface SavingsLedger {
  sources: SavingsSource[];
  /** Sum of every source's tokensSaved (mixed scope — see each row's `scope`). */
  totalTokens: number;
}

/** sypi-compaction's tool-result truncation marker core: `[N chars truncated]`. */
const TRUNCATION_MARKER = /\[(\d+) chars truncated\]/g;
/**
 * coding-agent tool-result policy truncation note. Its stats clause states both sides of
 * the trade — `kept <N> of <M> lines, <kept size> of <original size>` — so the
 * saving reads off the note itself.
 */
const TRUNCATION_NOTE =
  /\[sypi: [^\n]*? - kept \d+ of \d+ lines, ([\d.]+) (B|kB|MB) of ([\d.]+) (B|kB|MB) - /g;

/** The units coding-agent policy note formats sizes in, in bytes. */
const BYTE_UNITS: Readonly<Record<string, number>> = { B: 1, kB: 1024, MB: 1024 * 1024 };

/** One `<number> <unit>` size out of a truncation note, in bytes; undefined if unreadable. */
function parseNoteBytes(value: string | undefined, unit: string | undefined): number | undefined {
  const scale = unit === undefined ? undefined : BYTE_UNITS[unit];
  const size = Number(value);
  if (scale === undefined || !Number.isFinite(size)) return undefined;
  return size * scale;
}

/**
 * Every leaf string across the session entries, flattened so the char-based
 * savings scanners can read the markers peer extensions left in the
 * transcript. Depth-bounded so a pathological entry can't spin.
 */
export function collectStrings(entries: readonly unknown[]): string[] {
  const out: string[] = [];
  const walk = (value: unknown, depth: number): void => {
    if (depth > 8) return;
    if (typeof value === "string") {
      out.push(value);
    } else if (Array.isArray(value)) {
      for (const v of value) walk(v, depth + 1);
    } else if (typeof value === "object" && value !== null) {
      for (const v of Object.values(value as Record<string, unknown>)) walk(v, depth + 1);
    }
  };
  for (const entry of entries) walk(entry, 0);
  return out;
}

/** Chars trimmed by sypi-compaction's tool-result truncation, summed → tokens. */
export function compactionSavings(strings: readonly string[]): {
  tokensSaved: number;
  events: number;
} {
  let chars = 0;
  let events = 0;
  for (const s of strings) {
    for (const m of s.matchAll(TRUNCATION_MARKER)) {
      const n = Number(m[1]);
      if (Number.isFinite(n)) {
        chars += n;
        events += 1;
      }
    }
  }
  return { tokensSaved: Math.round(chars / CHARS_PER_TOKEN), events };
}

/**
 * Chars saved by coding-agent tool-result condensers: per truncation note, the
 * original size minus what survived. kB/MB figures are rounded to one decimal
 * in the note, so a large result's saving is approximate — never fabricated.
 */
export function toolresultSavings(strings: readonly string[]): {
  tokensSaved: number;
  events: number;
} {
  let chars = 0;
  let events = 0;
  for (const s of strings) {
    for (const m of s.matchAll(TRUNCATION_NOTE)) {
      const kept = parseNoteBytes(m[1], m[2]);
      const original = parseNoteBytes(m[3], m[4]);
      if (kept === undefined || original === undefined) continue;
      events += 1;
      chars += Math.max(0, original - kept);
    }
  }
  return { tokensSaved: Math.round(chars / CHARS_PER_TOKEN), events };
}

/** Why there is no rtk tally to show: the host never ran it, or it ran and gave nothing. */
export type RtkUnmeasured = "refused" | "unavailable";

/**
 * rtk's own lifetime tally, or the reason it is missing. A reading that never
 * happened is a distinct state from a zero tally, so the row can say so
 * instead of reporting nothing saved.
 */
export type RtkGain =
  | { readonly measured: true; readonly tokensSaved: number; readonly events: number }
  | { readonly measured: false; readonly reason: RtkUnmeasured };

/** What each unmeasured reason tells the reader, in place of a fabricated number. */
const RTK_UNMEASURED_NOTES: Readonly<Record<RtkUnmeasured, string>> = {
  refused: "exec refused — tally unavailable",
  unavailable: "run `rtk gain` — tally unavailable",
};

export interface SavingsInput {
  entries: readonly unknown[];
  /** rtk's own lifetime tally (`rtk gain`), or why there is none. */
  rtk: RtkGain;
}

/**
 * The unified savings receipt: one row per plugin, folded into a single
 * total. rtk/compaction/toolresult are measured; inclean/slop show as honest
 * unmeasured rows rather than a fabricated number.
 */
export function buildSavings(input: SavingsInput): SavingsLedger {
  const strings = collectStrings(input.entries);
  const compaction = compactionSavings(strings);
  const toolresult = toolresultSavings(strings);
  const sources: SavingsSource[] = [
    {
      plugin: "rtk",
      tokensSaved: input.rtk.measured ? input.rtk.tokensSaved : 0,
      events: input.rtk.measured ? input.rtk.events : 0,
      measured: input.rtk.measured,
      scope: "lifetime",
      note: input.rtk.measured ? "lifetime (rtk gain)" : RTK_UNMEASURED_NOTES[input.rtk.reason],
    },
    {
      plugin: "compaction",
      tokensSaved: compaction.tokensSaved,
      events: compaction.events,
      measured: compaction.events > 0,
      scope: "session",
      note: "tool-result truncation",
    },
    {
      plugin: "toolresult",
      tokensSaved: toolresult.tokensSaved,
      events: toolresult.events,
      measured: toolresult.events > 0,
      scope: "session",
      note: "condenser",
    },
    {
      plugin: "inclean",
      tokensSaved: 0,
      events: 0,
      measured: false,
      scope: "session",
      note: "input filler-strip — not metered",
    },
    {
      plugin: "slop",
      tokensSaved: 0,
      events: 0,
      measured: false,
      scope: "session",
      note: "quality scanner — no token savings",
    },
  ];
  const ranked = sources.toSorted(
    (a, b) => Number(b.measured) - Number(a.measured) || b.tokensSaved - a.tokensSaved,
  );
  return { sources: ranked, totalTokens: sources.reduce((acc, s) => acc + s.tokensSaved, 0) };
}
