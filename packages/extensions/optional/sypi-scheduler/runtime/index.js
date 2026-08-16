/**
 * sypi-scheduler: schedule a prompt by cron, interval, or one-time trigger.
 * into the live session when it fires.
 *
 * One op-dispatch tool (`schedule`: add | list | remove | run-now). Firing
 * only injects the prompt via `api.sendUserMessage`; it never auto-executes
 * anything beyond that, so the agent's normal permission gate still governs
 * whatever the prompt asks for. A single-runner PID lock (`store.ts`) means
 * only one SyPi instance fires at a time; a crashed runner's stale lock is
 * taken over on the next live session's tick. `/schedule` opens a board to
 * review/run/remove schedules; adding is the model's job through the tool.
 */
import { randomUUID } from "node:crypto";
import { Type } from "typebox";
import {
  genericToolCard,
  getSelectListTheme,
  pickValue,
  strArg,
  toolCardRenderers,
} from "@synthryn/sypi-coding-agent/extension-api";
import { nextFire, ScheduleParseError, validateSchedule } from "./cron.js";
import {
  acquireRunnerLock,
  addSchedule,
  listSchedules,
  persistUpdates,
  processAlive,
  releaseRunnerLock,
  removeSchedule,
} from "./store.js";
import { registerPrompt } from "./prompts.js";
/** How often the runner wakes to fire due schedules (real time; tests drive it). */
export const TICK_MS = 30_000;
function ok(text) {
  return { content: [{ type: "text", text }], details: undefined };
}
function fail(text) {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}
function json(value) {
  return ok(JSON.stringify(value, null, 2));
}
function view(s) {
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
export function fireDue(now, send, onCorrupt) {
  const updates = [];
  const fired = [];
  for (const s of listSchedules(onCorrupt)) {
    if (!s.enabled || s.nextRunAt === null || s.nextRunAt > now) continue;
    send(s.prompt);
    fired.push(s.id);
    let next = null;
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
/** One runner tick: fire due schedules only when THIS process holds the lock. */
export function runTick(deps) {
  if (!acquireRunnerLock(deps)) return;
  fireDue(deps.now(), deps.send, deps.onCorrupt);
}
function liveLockDeps() {
  return { now: () => Date.now(), pid: process.pid, isAlive: processAlive };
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
function describeNext(s) {
  if (!s.enabled) return "disabled";
  if (s.nextRunAt === null) return "no upcoming run";
  return `next ${new Date(s.nextRunAt).toISOString()}`;
}
function truncate(text, max = 60) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
function listText(schedules) {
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
async function openBoard(api, ctx) {
  for (;;) {
    const schedules = listSchedules((m) => ctx.ui.notify(m, "warning"));
    if (schedules.length === 0) {
      ctx.ui.notify("scheduler: no schedules — add one with the `schedule` tool (op:add)", "info");
      return;
    }
    const theme = getSelectListTheme();
    const items = schedules.map((s) => ({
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
      api.sendUserMessage(schedule.prompt);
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
 * the live `api.sendUserMessage` seam.
 */
export function registerScheduler(api, lockDeps = liveLockDeps()) {
  const send = (prompt) => {
    api.sendUserMessage(prompt);
  };
  const runnerDeps = (onCorrupt) => ({
    ...lockDeps,
    send,
    ...(onCorrupt ? { onCorrupt } : {}),
  });
  let timer;
  const startRunner = (ctx) => {
    if (timer !== undefined) return;
    const onCorrupt = (m) => ctx.ui.notify(m, "warning");
    runTick(runnerDeps(onCorrupt)); // catch up anything due from a prior downtime
    timer = setInterval(() => {
      runTick(runnerDeps(onCorrupt));
    }, TICK_MS);
    if (typeof timer.unref === "function") timer.unref();
  };
  const stopRunner = () => {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    releaseRunnerLock(lockDeps);
  };
  api.on("session_start", (_event, ctx) => {
    startRunner(ctx);
  });
  api.on("session_shutdown", () => {
    stopRunner();
  });
  api.registerTool({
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
    execute(_toolCallId, params) {
      return Promise.resolve(runOp(params, send));
    },
  });
  api.registerCommand("schedule", {
    description: "Review scheduled prompts: /schedule opens the board, /schedule list prints them.",
    handler: async (args, ctx) => {
      const verb = args.trim().toLowerCase();
      if (verb === "list" || !ctx.hasUI) {
        ctx.ui.notify(listText(listSchedules((m) => ctx.ui.notify(m, "warning"))), "info");
        return;
      }
      await openBoard(api, ctx);
    },
  });
}
function runOp(params, send) {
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
      const schedule = {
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
      const never = params.op;
      return fail(`unknown op: ${String(never)}`);
    }
  }
}
export default function (api) {
  registerScheduler(api);
  registerPrompt(api);
}
