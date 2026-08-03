/**
 * sypi-core/tui/activity — what the agent is doing, right now, in the words of
 * the tool doing it.
 *
 * A tool declares its own present-tense phrasing beside the rest of its card
 * spec; the indicator composes that with the arguments already streaming in
 * before the call executes. Nothing here infers a verb from a tool name and
 * nothing asks the model to narrate itself: a guessed activity reads exactly
 * like a true one, and a narrated one costs tokens on every turn.
 *
 * Arguments arrive in fragments, so the subject is re-read on every update and
 * the indicator simply shows the verb until one resolves. When no live call has
 * declared anything, the line falls back to {@link PLAIN_ACTIVITY} rather than
 * inventing activity to fill the space.
 */
import type { Fg } from "../../packages/coding-agent/src/core/card.ts";
import { truncateToWidth, visibleWidth } from "../width.ts";
import {
  ACTIVITY_MOTION,
  compactElapsed,
  type MotionLevel,
  motionAllowed,
  spinnerFrame,
} from "@synthryn/sypi-coding-agent";
import type { LineBuilder } from "../../packages/coding-agent/src/core/tui/layout.ts";

/** Shown while nothing true is known — never a guess dressed up as one. */
export const PLAIN_ACTIVITY = "working";

/** Still mark for a level that forbids motion: nf-fa-circle-o. */
export const ACTIVITY_STILL_MARK = "";

/** Columns a subject is cut to before the width ladder ever sees it. */
export const SUBJECT_MAX_COLUMNS = 24;

/** Leading `KEY=value` assignments, which is where a command hides a secret. */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=\S*$/;

/** What one tool says about the work it is about to do. */
export interface ActivityDeclaration {
  /** Present participle naming the work: `reading`, `searching`, `running`. */
  readonly verb: string;
  /** The subject, read from the call's arguments; omit when there is none to name. */
  readonly subject?: (args: unknown) => string;
}

/**
 * The identifying part of a raw argument. A path becomes its basename and a
 * command becomes its program name, both because the indicator is a glance —
 * and because dropping a command's leading assignments keeps an inline secret
 * off a surface that stays on screen after the call has scrolled away.
 */
export function activitySubject(raw: string): string {
  const text = raw.replace(/\s+/g, " ").trim();
  if (text === "") return "";
  const single = !text.includes(" ");
  if (single && text.includes("/")) return cut(text.split("/").filter(Boolean).at(-1) ?? text);
  if (single) return cut(text);
  const words = text.split(" ").filter((word) => !ASSIGNMENT.test(word));
  return cut(words[0] ?? "");
}

function cut(text: string): string {
  return visibleWidth(text) <= SUBJECT_MAX_COLUMNS
    ? text
    : truncateToWidth(text, SUBJECT_MAX_COLUMNS, "…");
}

/**
 * The declarations tools have made. Extensions fill the shared one at
 * registration; a test builds its own so nothing leaks between suites.
 */
export class ActivityRegistry {
  private readonly declarations = new Map<string, ActivityDeclaration>();

  /** Record what a tool says about itself. A later declaration replaces an earlier one. */
  declare(tool: string, declaration: ActivityDeclaration): void {
    if (declaration.verb.trim() === "") return;
    this.declarations.set(tool, declaration);
  }

  get(tool: string): ActivityDeclaration | undefined {
    return this.declarations.get(tool);
  }

  /** Drop every declaration — what a reload does before extensions re-register. */
  clear(): void {
    this.declarations.clear();
  }

  get size(): number {
    return this.declarations.size;
  }
}

/** The session-wide inventory `toolCardRenderers` writes into. */
export const declaredActivities = new ActivityRegistry();

/** What the indicator says: a declared verb and whatever subject resolved. */
export interface ActivityPhrase {
  readonly verb: string;
  /** Empty until the arguments naming it have finished streaming. */
  readonly subject: string;
}

/** One call in flight, as the indicator sees it. */
export interface LiveActivity extends ActivityPhrase {
  readonly id: string;
  readonly tool: string;
  readonly startedAt: number;
}

/**
 * The phrase `tool` makes of these arguments, or undefined when it declared
 * none — the composition, without the live set, for a caller that already
 * tracks its own timing.
 */
export function activityPhrase(
  registry: ActivityRegistry,
  tool: string,
  args: unknown,
): ActivityPhrase | undefined {
  const declaration = registry.get(tool);
  if (declaration === undefined) return undefined;
  return { verb: declaration.verb, subject: subjectOf(declaration, args) };
}

/**
 * The live calls, newest last. A turn that moves from one tool to the next just
 * begins another call, so {@link current} follows the work without anything
 * having to sequence it.
 */
export class ActivityTracker {
  private readonly registry: ActivityRegistry;
  private readonly now: () => number;
  private readonly live = new Map<string, LiveActivity>();

  constructor(registry: ActivityRegistry = declaredActivities, now: () => number = Date.now) {
    this.registry = registry;
    this.now = now;
  }

  /**
   * Start tracking a call. Returns false when its tool declared no phrasing,
   * which is the case that keeps the plain indicator honest.
   */
  begin(id: string, tool: string, args?: unknown): boolean {
    const declaration = this.registry.get(tool);
    if (declaration === undefined) return false;
    this.live.set(id, {
      id,
      tool,
      verb: declaration.verb,
      subject: subjectOf(declaration, args),
      startedAt: this.now(),
    });
    return true;
  }

  /** Re-read the subject as more of the call's arguments arrive. */
  update(id: string, args: unknown): void {
    const activity = this.live.get(id);
    if (activity === undefined) return;
    const declaration = this.registry.get(activity.tool);
    if (declaration === undefined) return;
    const subject = subjectOf(declaration, args);
    if (subject !== "") this.live.set(id, { ...activity, subject });
  }

  end(id: string): void {
    this.live.delete(id);
  }

  clear(): void {
    this.live.clear();
  }

  get size(): number {
    return this.live.size;
  }

  /** The newest live call, or undefined while nothing is running. */
  current(): LiveActivity | undefined {
    let latest: LiveActivity | undefined;
    for (const activity of this.live.values()) latest = activity;
    return latest;
  }
}

/** The session-wide live set the shared card seam reports into. */
export const liveActivities = new ActivityTracker();

function subjectOf(declaration: ActivityDeclaration, args: unknown): string {
  const raw = declaration.subject?.(args) ?? "";
  return typeof raw === "string" ? activitySubject(raw) : "";
}

/**
 * The collapse ladder, widest first. Every rung is a complete phrase; the
 * elapsed cell goes before the subject, and the verb is what survives.
 */
function rungs(phrase: ActivityPhrase | undefined, elapsedMs: number | undefined): string[] {
  if (phrase === undefined) return [PLAIN_ACTIVITY];
  const { verb, subject } = phrase;
  const withSubject = subject === "" ? verb : `${verb} ${subject}`;
  const elapsed = elapsedMs === undefined ? "" : ` · ${compactElapsed(elapsedMs)}`;
  return [`${withSubject}${elapsed}`, withSubject, verb];
}

/**
 * The activity as one line of text at `width`, no mark: what a host that draws
 * its own running indicator wants. Falls through to the widest rung that fits,
 * then truncates rather than overflowing.
 */
export function activityMessage(
  phrase: ActivityPhrase | undefined,
  width: number,
  elapsedMs?: number,
): string {
  const room = Math.max(0, Math.floor(width));
  if (room === 0) return "";
  const candidates = rungs(phrase, elapsedMs);
  for (const candidate of candidates) {
    if (visibleWidth(candidate) <= room) return candidate;
  }
  const last = candidates.at(-1) ?? PLAIN_ACTIVITY;
  return truncateToWidth(last, room, "…");
}

export interface ActivityLineOptions {
  readonly activity: LiveActivity | undefined;
  readonly fg: Fg;
  readonly level: MotionLevel;
  /** Wall clock — the mark's frame and the elapsed cell both read it. */
  readonly now: number;
}

/**
 * The indicator as a mounted line: a mark, then the activity. The mark turns
 * only where the level allows it and holds still otherwise, so a user who
 * cannot tolerate motion still sees that work is live.
 */
export function activityLine(options: ActivityLineOptions): LineBuilder {
  const { activity, fg, level, now } = options;
  const turning = motionAllowed(level, ACTIVITY_MOTION.intensity, "live");
  const mark = turning
    ? spinnerFrame(Math.floor(now / ACTIVITY_MOTION.periodMs))
    : ACTIVITY_STILL_MARK;
  const elapsed = activity === undefined ? undefined : Math.max(0, now - activity.startedAt);
  return (width) => {
    const room = Math.max(0, Math.floor(width));
    const markWidth = visibleWidth(mark);
    if (room <= markWidth) return [truncateToWidth(mark, room, "…")];
    const text = activityMessage(activity, room - markWidth - 1, elapsed);
    return [`${fg("accent", mark)} ${fg("dim", text)}`];
  };
}
