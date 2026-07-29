/**
 * sypi-scheduler — schedule a prompt on cron / interval / once, injected
 * into the live session when it fires.
 *
 * One op-dispatch tool (`schedule`: add | list | remove | run-now). Firing
 * only injects the prompt via `pi.sendUserMessage`; it never auto-executes
 * anything beyond that, so the agent's normal permission gate still governs
 * whatever the prompt asks for. A single-runner PID lock (`store.ts`) means
 * only one pi instance fires at a time; a crashed runner's stale lock is
 * taken over on the next live session's tick. `/schedule` opens a board to
 * review/run/remove schedules; adding is the model's job through the tool.
 */
import { randomUUID } from "node:crypto";
import { type Static, Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent";
import { getSelectListTheme } from "@synthryn/sypi-coding-agent";
import type { SelectItem } from "@synthryn/sypi-tui";
import { genericToolCard, strArg, toolCardRenderers } from "../../core/toolcard.ts";
import { pickValue } from "../../core/tui/board.ts";
import {
  hasReviewSchedule,
  runStalenessProbe,
  upstreamWatchRoot,
  weeklyReviewSeed,
} from "../../tooling/upstream/schedule.ts";
import { nextFire, ScheduleParseError, validateSchedule } from "./cron.ts";
import {
  acquireRunnerLock,
  addSchedule,
  listSchedules,
  type LockDeps,
  persistUpdates,
  processAlive,
  releaseRunnerLock,
  type Schedule,
  removeSchedule,
} from "./store.ts";

/** How often the runner wakes to fire due schedules (real time; tests drive it). */
export const TICK_MS = 30_000;

type ToolResult = {
  content: { type: "text"; text: string }[];
  details: unknown;
  isError?: boolean;
};

function ok(text: string): ToolResult {
  return { content: [{ type: "text", text }], details: undefined };
}

function fail(text: string): ToolResult {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}

function json(value: unknown): ToolResult {
  return ok(JSON.stringify(value, null, 2));
}

function view(s: Schedule): Record<string, unknown> {
  return {
    id: s.id,
    kind: s.kind,
    expr: s.expr,
    prompt: s.prompt,
    enabled: s.enabled,
    nextRunAt: s.nextRunAt === null ? null : new Date(s.nextRunAt).toISOString(),
    lastRunAt: s.lastRunAt === null ? null : new Date(s.lastRunAt).toISOString(),
    runCount: s.runCount,
  };
}

/**
 * Fire every enabled schedule due at `now`: inject the prompt, bump its
 * counters, recompute its next run. One fire per due schedule, never a
 * catch-up storm, so downtime doesn't replay missed fires. Returns the ids fired.
 */
export function fireDue(
  now: number,
  send: (prompt: string) => void,
  onCorrupt?: (message: string) => void,
): string[] {
  const updates: Schedule[] = [];
  const fired: string[] = [];
  for (const s of listSchedules(onCorrupt)) {
    if (!s.enabled || s.nextRunAt === null || s.nextRunAt > now) continue;
    send(s.prompt);
    fired.push(s.id);
    let next: number | null = null;
    if (s.kind !== "once") {
      try {
        next = nextFire(s.kind, s.expr, now);
      } catch {
        next = null; // a schedule string that stopped parsing — retire it
      }
    }
    updates.push({
      ...s,
      lastRunAt: now,
      runCount: s.runCount + 1,
      nextRunAt: next,
      enabled: s.kind !== "once" && next !== null,
    });
  }
  persistUpdates(updates);
  return fired;
}

export interface RunnerDeps extends LockDeps {
  send: (prompt: string) => void;
  onCorrupt?: (message: string) => void;
}

/** One runner tick: fire due schedules only when THIS process holds the lock. */
export function runTick(deps: RunnerDeps): void {
  if (!acquireRunnerLock(deps)) return;
  fireDue(deps.now(), deps.send, deps.onCorrupt);
}

function liveLockDeps(): LockDeps {
  return { now: () => Date.now(), pid: process.pid, isAlive: processAlive };
}

/**
 * In this fork's own checkout, seed the standing weekly upstream-review
 * schedule — written only when absent, so an existing (or user-edited) one is
 * preserved — and surface the review-staleness banner. Any other cwd is a
 * no-op: the shipped product never schedules maintainer work for a user.
 */
export function seedUpstreamReview(ctx: ExtensionContext): void {
  const root = upstreamWatchRoot(ctx.cwd);
  if (root === undefined) return;
  const warn = (message: string): void => ctx.ui.notify(message, "warning");
  if (!hasReviewSchedule(listSchedules(warn).map((s) => s.prompt))) {
    const seed = weeklyReviewSeed(root);
    const now = Date.now();
    let nextRunAt: number | null = null;
    try {
      nextRunAt = nextFire(seed.kind, seed.expr, now);
    } catch (error) {
      if (!(error instanceof ScheduleParseError)) throw error;
      warn(
        `scheduler: review cadence "${seed.expr}" unparseable - fix cadenceCron in upstream-watch.json`,
      );
    }
    if (nextRunAt !== null) {
      addSchedule({
        id: randomUUID().slice(0, 8),
        prompt: seed.prompt,
        kind: seed.kind,
        expr: seed.expr,
        enabled: true,
        createdAt: new Date(now).toISOString(),
        nextRunAt,
        lastRunAt: null,
        runCount: 0,
      });
    }
  }
  runStalenessProbe(warn);
}

const ToolParamsSchema = Type.Object({
  op: Type.Union(
    [Type.Literal("add"), Type.Literal("list"), Type.Literal("remove"), Type.Literal("run-now")],
    { description: "Which scheduler action to run." },
  ),
  kind: Type.Optional(
    Type.Union([Type.Literal("cron"), Type.Literal("interval"), Type.Literal("once")], {
      description: "op:'add' — cron (5-field), interval (30m/2h), or once (ISO timestamp).",
    }),
  ),
  expr: Type.Optional(
    Type.String({
      description:
        "op:'add' — the schedule: a 5-field cron `min hour dom month dow`, an interval like " +
        "`30m`/`2h`, or an ISO-8601 timestamp for `once`.",
    }),
  ),
  prompt: Type.Optional(
    Type.String({ description: "op:'add' — the prompt to inject when the schedule fires." }),
  ),
  id: Type.Optional(Type.String({ description: "op:'remove'/'run-now' — the schedule id." })),
});

type ScheduleToolParams = Static<typeof ToolParamsSchema>;

function describeNext(s: Schedule): string {
  if (!s.enabled) return "disabled";
  if (s.nextRunAt === null) return "no upcoming run";
  return `next ${new Date(s.nextRunAt).toISOString()}`;
}

function truncate(text: string, max = 60): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function listText(schedules: readonly Schedule[]): string {
  if (schedules.length === 0) return "scheduler: no schedules";
  return schedules
    .map((s) => `${s.id}  [${s.kind}] ${s.expr}  ${describeNext(s)}  — ${truncate(s.prompt, 48)}`)
    .join("\n");
}

/**
 * The `/schedule` board (Convention A, centered): pick a schedule, then run it
 * now or remove it; loops until dismissed. Falls back to a text notice when
 * there is nothing to show or no UI.
 */
async function openBoard(pi: ExtensionAPI, ctx: ExtensionContext): Promise<void> {
  for (;;) {
    const schedules = listSchedules((m) => ctx.ui.notify(m, "warning"));
    if (schedules.length === 0) {
      ctx.ui.notify("scheduler: no schedules — add one with the `schedule` tool (op:add)", "info");
      return;
    }
    const theme = getSelectListTheme();
    const items: SelectItem[] = schedules.map((s) => ({
      value: s.id,
      label: `${s.kind} ${s.expr}`,
      description: `${describeNext(s)} · ${truncate(s.prompt)}`,
    }));
    const id = await pickValue(ctx, items, theme, "centered");
    if (id === undefined) return;
    const schedule = schedules.find((s) => s.id === id);
    if (schedule === undefined) continue;
    const action = await pickValue(
      ctx,
      [
        { value: "run", label: "run now", description: "inject the prompt into this session now" },
        { value: "remove", label: "remove", description: "delete this schedule" },
      ],
      theme,
      "centered",
    );
    if (action === "run") {
      pi.sendUserMessage(schedule.prompt);
      ctx.ui.notify(`scheduler: ran ${id}`, "info");
      return;
    }
    if (action === "remove") {
      removeSchedule(id);
      ctx.ui.notify(`scheduler: removed ${id}`, "info");
      continue;
    }
    // Esc on the action pick — back to the schedule list.
  }
}

/**
 * Wire the extension. `lockDeps` is injected by tests (clock/pid/liveness);
 * production uses the system clock and real process identity. `send` is always
 * the live `pi.sendUserMessage` seam.
 */
export function registerScheduler(pi: ExtensionAPI, lockDeps: LockDeps = liveLockDeps()): void {
  const send = (prompt: string): void => {
    pi.sendUserMessage(prompt);
  };

  const runnerDeps = (onCorrupt?: (message: string) => void): RunnerDeps => ({
    ...lockDeps,
    send,
    ...(onCorrupt ? { onCorrupt } : {}),
  });

  let timer: ReturnType<typeof setInterval> | undefined;

  const startRunner = (ctx: ExtensionContext): void => {
    if (timer !== undefined) return;
    const onCorrupt = (m: string): void => ctx.ui.notify(m, "warning");
    runTick(runnerDeps(onCorrupt)); // catch up anything due from a prior downtime
    timer = setInterval(() => {
      runTick(runnerDeps(onCorrupt));
    }, TICK_MS);
    if (typeof timer.unref === "function") timer.unref();
  };

  const stopRunner = (): void => {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    releaseRunnerLock(lockDeps);
  };

  pi.on("session_start", (_event, ctx) => {
    startRunner(ctx);
    seedUpstreamReview(ctx);
  });

  pi.on("session_shutdown", () => {
    stopRunner();
  });

  pi.registerTool({
    ...toolCardRenderers("schedule", genericToolCard({ target: (a) => strArg(a, "op") ?? "" })),
    name: "schedule",
    label: "Schedule a prompt",
    description:
      "Schedule a prompt to be injected into the session later, on a recurring or one-off " +
      "timer. op:'add' {kind,expr,prompt} registers one — kind 'cron' (5-field `min hour dom " +
      "month dow`), 'interval' (`30m`/`2h`/`45s`/`1d`), or 'once' (ISO timestamp); op:'list' " +
      "shows all; op:'remove' {id} deletes one; op:'run-now' {id} injects a schedule's prompt " +
      "immediately. Firing only injects the prompt — the permission gate still governs it.",
    parameters: ToolParamsSchema,
    execute(_toolCallId, params): Promise<ToolResult> {
      return Promise.resolve(runOp(params, send));
    },
  });

  pi.registerCommand("schedule", {
    description: "Review scheduled prompts: /schedule opens the board, /schedule list prints them.",
    handler: async (args, ctx): Promise<void> => {
      const verb = args.trim().toLowerCase();
      if (verb === "list" || !ctx.hasUI) {
        ctx.ui.notify(listText(listSchedules((m) => ctx.ui.notify(m, "warning"))), "info");
        return;
      }
      await openBoard(pi, ctx);
    },
  });
}

function runOp(params: ScheduleToolParams, send: (prompt: string) => void): ToolResult {
  switch (params.op) {
    case "add": {
      const { kind, expr, prompt } = params;
      if (kind === undefined || expr === undefined || prompt === undefined) {
        return fail("op:'add' needs kind, expr, and prompt.");
      }
      try {
        validateSchedule(kind, expr);
      } catch (error) {
        if (error instanceof ScheduleParseError) return fail(error.message);
        throw error;
      }
      const now = Date.now();
      const nextRunAt = nextFire(kind, expr, now);
      if (nextRunAt === null) {
        return fail(
          kind === "once"
            ? `once: "${expr}" is in the past — nothing to schedule.`
            : `cron: "${expr}" has no upcoming run within the next year.`,
        );
      }
      const schedule: Schedule = {
        id: randomUUID().slice(0, 8),
        prompt,
        kind,
        expr,
        enabled: true,
        createdAt: new Date(now).toISOString(),
        nextRunAt,
        lastRunAt: null,
        runCount: 0,
      };
      addSchedule(schedule);
      return json({ added: view(schedule) });
    }
    case "list":
      return json({ schedules: listSchedules().map(view) });
    case "remove": {
      const id = params.id?.trim();
      if (id === undefined || id === "") return fail("op:'remove' needs an id.");
      return removeSchedule(id) ? json({ removed: id }) : fail(`no schedule with id ${id}`);
    }
    case "run-now": {
      const id = params.id?.trim();
      if (id === undefined || id === "") return fail("op:'run-now' needs an id.");
      const schedule = listSchedules().find((s) => s.id === id);
      if (schedule === undefined) return fail(`no schedule with id ${id}`);
      send(schedule.prompt);
      const now = Date.now();
      persistUpdates([{ ...schedule, lastRunAt: now, runCount: schedule.runCount + 1 }]);
      return json({ ran: id });
    }
    default: {
      const never: never = params.op;
      return fail(`unknown op: ${String(never)}`);
    }
  }
}

export default function (pi: ExtensionAPI): void {
  registerScheduler(pi);
}
