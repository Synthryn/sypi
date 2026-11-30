import {
  dayKey,
  emptyApprovals,
  emptyReq,
  emptyTool,
  type Approvals,
  type Req,
  type Store,
  type Tool,
} from "./store.ts";

export type Span = "day" | "week" | "month" | "all";
export const SPANS: readonly Span[] = ["day", "week", "month", "all"];
export interface Filter {
  readonly span: Span;
  /** A model id or project name; empty keeps all. */
  readonly model: string;
  readonly project: string;
}
export interface DayPoint {
  readonly day: string;
  readonly input: number;
  readonly output: number;
  readonly usd: number;
  readonly requests: number;
  readonly waitMs: number;
  readonly waited: number;
}
export interface Summary {
  readonly days: readonly DayPoint[];
  readonly total: Req;
  readonly models: readonly (readonly [string, Req])[];
  readonly tools: readonly (readonly [string, Tool])[];
  readonly toolTotal: Tool;
  readonly approvals: Approvals;
  readonly compactions: number;
  readonly children: number;
  readonly childrenFailed: number;
  readonly blocked: number;
  readonly runs: number;
  readonly runMs: number;
  readonly files: number;
  readonly lines: number;
  readonly hours: readonly number[];
  readonly sessions: { readonly n: number; readonly averageMs: number; readonly longestMs: number };
  /** Every model and project in the retained days, for the filter choices. */
  readonly knownModels: readonly string[];
  readonly knownProjects: readonly string[];
  readonly streak: {
    readonly current: number;
    readonly longest: number;
    readonly activeDays: number;
  };
  /** Days the filter covers, oldest first. */
  readonly from: string;
  readonly to: string;
}

const DAY_MS = 86_400_000;
const SPAN_DAYS = { day: 1, week: 7, month: 30 } as const;
/** The day chart shows at least a week and at most this many days. */
const CHART_MIN = 7;
const CHART_MAX = 90;

/** The `count` days ending at `now`, oldest first. */
export function daysBack(now: number, count: number, utc: boolean): string[] {
  const noon = new Date(now);
  if (utc) noon.setUTCHours(12, 0, 0, 0);
  else noon.setHours(12, 0, 0, 0);
  return Array.from({ length: count }, (_, i) =>
    dayKey(noon.getTime() - (count - 1 - i) * DAY_MS, utc),
  );
}

const addReq = (into: Req, from: Req) => {
  into.n += from.n;
  into.input += from.input;
  into.output += from.output;
  into.cacheRead += from.cacheRead;
  into.cacheWrite += from.cacheWrite;
  into.usd += from.usd;
  into.unpriced += from.unpriced;
  into.ms += from.ms;
  into.timed += from.timed;
  into.slowest = Math.max(into.slowest, from.slowest);
  into.failed += from.failed;
  into.cancelled += from.cancelled;
};
const addTool = (into: Tool, from: Tool) => {
  into.n += from.n;
  into.ok += from.ok;
  into.failed += from.failed;
  into.refused += from.refused;
  into.ms += from.ms;
  into.slowest = Math.max(into.slowest, from.slowest);
};

/** The day `delta` days from a `YYYY-MM-DD` key. */
const shift = (day: string, delta: number) =>
  dayKey(Date.parse(`${day}T12:00:00Z`) + delta * DAY_MS, true);

/** Consecutive days with a model request, ending today (or yesterday when today has none yet), and the longest run. */
function streaks(store: Store, today: string) {
  const active = new Set(
    Object.entries(store.days)
      .filter(([, projects]) =>
        Object.values(projects).some((bucket) =>
          Object.values(bucket.req).some((req) => req.n > 0),
        ),
      )
      .map(([day]) => day),
  );
  let longest = 0;
  let run = 0;
  const keys = [...active].toSorted();
  keys.forEach((day, i) => {
    run = keys[i - 1] === shift(day, -1) ? run + 1 : 1;
    longest = Math.max(longest, run);
  });
  let current = 0;
  for (
    let day = active.has(today) ? today : shift(today, -1);
    active.has(day);
    day = shift(day, -1)
  )
    current += 1;
  return { current, longest, activeDays: active.size };
}

const rank = <T>(map: Map<string, T>, weight: (item: T) => number) =>
  [...map].toSorted((a, b) => weight(b[1]) - weight(a[1]) || a[0].localeCompare(b[0]));

/** The days a filter's period covers, ending today. */
export function coveredDays(store: Store, span: Span, now: number, utc: boolean): Set<string> {
  return new Set(span === "all" ? Object.keys(store.days) : daysBack(now, SPAN_DAYS[span], utc));
}

/** What the panel and the exports show for a filter, as of `now`. */
export function summarize(store: Store, filter: Filter, now: number, utc: boolean): Summary {
  const retained = Object.keys(store.days).toSorted();
  const span = filter.span === "all" ? Math.max(1, retained.length) : SPAN_DAYS[filter.span];
  const today = daysBack(now, 1, utc)[0] as string;
  const covered = coveredDays(store, filter.span, now, utc);
  const chart = daysBack(now, Math.min(CHART_MAX, Math.max(CHART_MIN, span)), utc);
  const total = emptyReq("");
  const models = new Map<string, Req>();
  const tools = new Map<string, Tool>();
  const approvals = emptyApprovals();
  const toolTotal = emptyTool();
  const hours = Array.from({ length: 24 }, () => 0);
  const out = {
    compactions: 0,
    children: 0,
    childrenFailed: 0,
    blocked: 0,
    runs: 0,
    runMs: 0,
    files: 0,
    lines: 0,
  };
  const points = new Map<string, { -readonly [K in keyof DayPoint]: DayPoint[K] }>(
    chart.map((day) => [
      day,
      { day, input: 0, output: 0, usd: 0, requests: 0, waitMs: 0, waited: 0 },
    ]),
  );
  const knownModels = new Set<string>();
  const knownProjects = new Set<string>();
  for (const [day, projects] of Object.entries(store.days))
    for (const [project, bucket] of Object.entries(projects)) {
      knownProjects.add(project);
      for (const model of Object.keys(bucket.req)) knownModels.add(model);
      if (filter.project !== "" && project !== filter.project) continue;
      const point = points.get(day);
      for (const [model, req] of Object.entries(bucket.req)) {
        if (filter.model !== "" && model !== filter.model) continue;
        if (point) {
          point.input += req.input;
          point.output += req.output;
          point.usd += req.usd;
          point.requests += req.n;
        }
        if (!covered.has(day)) continue;
        addReq(total, req);
        const sum = models.get(model) ?? emptyReq(req.p);
        addReq(sum, req);
        models.set(model, sum);
      }
      if (point) {
        point.waitMs += bucket.approvals.waitMs;
        point.waited += bucket.approvals.waited;
      }
      if (!covered.has(day)) continue;
      for (const [name, tool] of Object.entries(bucket.tool)) {
        const sum = tools.get(name) ?? emptyTool();
        addTool(sum, tool);
        tools.set(name, sum);
        addTool(toolTotal, tool);
      }
      const a = bucket.approvals;
      approvals.asked += a.asked;
      approvals.allowed += a.allowed;
      approvals.denied += a.denied;
      approvals.waitMs += a.waitMs;
      approvals.waited += a.waited;
      approvals.longest = Math.max(approvals.longest, a.longest);
      for (const key of Object.keys(out) as (keyof typeof out)[]) out[key] += bucket[key];
      bucket.hours.forEach((count, hour) => {
        hours[hour] = (hours[hour] ?? 0) + count;
      });
    }
  const first = daysBack(now, Math.max(span, 1), utc)[0] as string;
  const live = Object.values(store.sessions).filter(
    (session) =>
      (filter.project === "" || session.project === filter.project) &&
      covered.has(dayKey(session.last, utc)),
  );
  const lengths = live.map((session) => session.last - session.first);

  return {
    days: [...points.values()],
    total,
    models: rank(models, (req) => req.input + req.output),
    tools: rank(tools, (tool) => tool.ms),
    toolTotal,
    approvals,
    ...out,
    hours,
    sessions: {
      n: live.length,
      averageMs:
        lengths.length === 0 ? 0 : Math.round(lengths.reduce((a, b) => a + b, 0) / lengths.length),
      longestMs: Math.max(0, ...lengths),
    },
    knownModels: [...knownModels].toSorted(),
    knownProjects: [...knownProjects].toSorted(),
    streak: streaks(store, today),
    from: filter.span === "all" && retained[0] !== undefined ? retained[0] : first,
    to: today,
  };
}
