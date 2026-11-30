import { coveredDays, type Filter } from "./query.ts";
import type { Bucket, Store } from "./store.ts";

/** The most one approved `workspace.write` holds; the newest days that fit are kept. */
export const WRITE_LIMIT = 24000;

const HEADER =
  "day,project,kind,name,count,failed,refused,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,cost_usd,total_ms,slowest_ms";
/** A CSV field: quoted when it holds a comma, quote or line break; a leading formula character is defused. */
const field = (value: string | number): string => {
  const raw = String(value);
  const safe = /^[=+\-@\t\r]/u.test(raw) && typeof value === "string" ? `'${raw}` : raw;
  return /[",\n\r]/u.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** The days and projects a filter keeps, newest day first; a model filter keeps only that model's requests. */
export function select(store: Store, filter: Filter, now: number, utc: boolean) {
  const covered = coveredDays(store, filter.span, now, utc);
  return Object.keys(store.days)
    .filter((day) => covered.has(day))
    .toSorted()
    .toReversed()
    .flatMap((day) =>
      Object.entries(store.days[day] ?? {})
        .filter(([project]) => filter.project === "" || project === filter.project)
        .map(([project, bucket]) => ({
          day,
          project,
          bucket: {
            ...bucket,
            req: Object.fromEntries(
              Object.entries(bucket.req).filter(
                ([model]) => filter.model === "" || model === filter.model,
              ),
            ),
          } satisfies Bucket,
        })),
    );
}

function rows(day: string, project: string, bucket: Bucket): string[] {
  const row = (kind: string, name: string, values: readonly (string | number)[]) =>
    [day, project, kind, name, ...values].map(field).join(",");
  const out: string[] = [];
  for (const [model, r] of Object.entries(bucket.req))
    out.push(
      row("model", model, [
        r.n,
        r.failed,
        r.cancelled,
        r.input,
        r.output,
        r.cacheRead,
        r.cacheWrite,
        r.usd.toFixed(6),
        r.ms,
        r.slowest,
      ]),
    );
  for (const [name, t] of Object.entries(bucket.tool))
    out.push(row("tool", name, [t.n, t.failed, t.refused, 0, 0, 0, 0, 0, t.ms, t.slowest]));
  const a = bucket.approvals;
  const blank = [0, 0, 0, 0, 0];
  out.push(
    row("approval", "allowed", [a.allowed, 0, 0, ...blank, 0, 0]),
    row("approval", "denied", [a.denied, 0, 0, ...blank, 0, 0]),
    row("approval", "answer-time", [a.waited, 0, 0, ...blank, a.waitMs, a.longest]),
    row("work", "turns", [bucket.runs, 0, 0, ...blank, bucket.runMs, 0]),
    row("work", "files", [bucket.files, 0, 0, ...blank, 0, 0]),
    row("work", "lines", [bucket.lines, 0, 0, ...blank, 0, 0]),
    row("work", "compactions", [bucket.compactions, 0, 0, ...blank, 0, 0]),
    row("work", "subagents", [bucket.children, bucket.childrenFailed, 0, ...blank, 0, 0]),
    row("work", "blocked", [bucket.blocked, 0, 0, ...blank, 0, 0]),
  );
  return out;
}

export interface Exported {
  readonly text: string;
  /** Days left out because the file would pass the write limit. */
  readonly dropped: number;
}

/** CSV, one row per day, project and model, tool or counter; newest days first, cut to the write limit. */
export function csv(store: Store, filter: Filter, now: number, utc: boolean): Exported {
  const picked = select(store, filter, now, utc);
  const lines = [HEADER];
  let size = HEADER.length + 1;
  let kept = 0;
  for (const { day, project, bucket } of picked) {
    const more = rows(day, project, bucket);
    const bytes = more.reduce((sum, line) => sum + line.length + 1, 0);
    if (size + bytes > WRITE_LIMIT) break;
    lines.push(...more);
    size += bytes;
    kept += 1;
  }
  return { text: `${lines.join("\n")}\n`, dropped: picked.length - kept };
}

/** JSON of the same days, as the ledger keeps them; newest days first, cut to the write limit. */
export function json(store: Store, filter: Filter, now: number, utc: boolean): Exported {
  const picked = select(store, filter, now, utc);
  const head = { generatedAt: new Date(now).toISOString(), filter, utc };
  for (let keep = picked.length; ; keep = keep <= 1 ? 0 : Math.floor(keep * 0.8)) {
    const days = picked.slice(0, keep).map((entry) => JSON.stringify(entry));
    const text = `${JSON.stringify(head).slice(0, -1)},"days":[\n${days.join(",\n")}\n]}\n`;
    if (text.length <= WRITE_LIMIT || keep === 0) return { text, dropped: picked.length - keep };
  }
}
