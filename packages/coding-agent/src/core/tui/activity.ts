import { truncateToWidth, visibleWidth } from "./width.ts";

export const DEFAULT_ACTIVITY = "working";
export const ACTIVITY_SUBJECT_MAX_COLUMNS = 24;

/** Format an elapsed tool call for a compact card header. */
export function formatDuration(milliseconds: number): string {
  const elapsed = Math.max(0, milliseconds);
  if (elapsed < 60_000) return `${(elapsed / 1_000).toFixed(1)}s`;
  const minutes = Math.floor(elapsed / 60_000);
  const seconds = Math.floor((elapsed % 60_000) / 1_000);
  return `${minutes}m${String(seconds).padStart(2, "0")}s`;
}

export interface ActivityDeclaration {
  readonly verb: string;
  readonly subject?: (args: unknown) => string;
}

export interface ActivityPhrase {
  readonly verb: string;
  readonly subject: string;
  /** Model-written one-line intent (the `i` tool-call argument), when the
   *  working indicator runs in model-intent mode. */
  readonly intent?: string;
}

export interface LiveActivity extends ActivityPhrase {
  readonly id: string;
  readonly tool: string;
  readonly startedAt: number;
}

export type ActivityListener = (current: LiveActivity | undefined) => void;

function cutSubject(text: string): string {
  return visibleWidth(text) <= ACTIVITY_SUBJECT_MAX_COLUMNS
    ? text
    : truncateToWidth(text, ACTIVITY_SUBJECT_MAX_COLUMNS, "…");
}

function skipAssignmentValue(text: string, start: number): number | undefined {
  const quote = text[start];
  if (quote !== '"' && quote !== "'") {
    let cursor = start;
    while (cursor < text.length && text[cursor] !== " ") cursor += 1;
    return cursor;
  }
  let cursor = start + 1;
  while (cursor < text.length) {
    if (text[cursor] === quote && (quote === "'" || text[cursor - 1] !== "\\")) {
      cursor += 1;
      while (cursor < text.length && text[cursor] !== " ") cursor += 1;
      return cursor;
    }
    cursor += 1;
  }
  return undefined;
}

function stripLeadingAssignments(text: string): string {
  let cursor = 0;
  while (cursor < text.length) {
    const assignment = /^[A-Za-z_][A-Za-z0-9_]*=/.exec(text.slice(cursor));
    if (assignment === null) break;
    const end = skipAssignmentValue(text, cursor + assignment[0].length);
    if (end === undefined) return "";
    cursor = end;
    while (text[cursor] === " ") cursor += 1;
  }
  return text.slice(cursor);
}

/** Reduce a path or command to a short subject without exposing leading environment values. */
export function activitySubject(raw: string): string {
  const text = raw.replace(/\s+/g, " ").trim();
  if (text === "") return "";
  const command = stripLeadingAssignments(text);
  const selected = command.split(" ")[0] ?? "";
  const pathParts = selected.split(/[\\/]/).filter(Boolean);
  return cutSubject(pathParts.at(-1) ?? selected);
}

function resolveSubject(declaration: ActivityDeclaration, args: unknown): string {
  const raw = declaration.subject?.(args) ?? "";
  return typeof raw === "string" ? activitySubject(raw) : "";
}

/** Read the optional model-written intent argument, dropping blank values. */
function extractIntent(args: unknown): string | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const value = (args as Record<string, unknown>)["i"];
  if (typeof value !== "string" || value.trim() === "") return undefined;
  return value;
}

/** Registry and live-call bridge shared by tool renderers and status surfaces. */
export class ActivityService {
  private readonly declarations = new Map<string, ActivityDeclaration>();
  private readonly live = new Map<string, LiveActivity>();
  private readonly listeners = new Set<ActivityListener>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  declare(tool: string, declaration: ActivityDeclaration): () => void {
    const name = tool.trim();
    const verb = declaration.verb.trim();
    if (name === "" || verb === "") return (): void => {};
    const stored: ActivityDeclaration = {
      verb,
      ...(declaration.subject === undefined ? {} : { subject: declaration.subject }),
    };
    this.declarations.set(name, stored);
    return (): void => {
      if (this.declarations.get(name) === stored) this.declarations.delete(name);
    };
  }

  phrase(tool: string, args: unknown): ActivityPhrase | undefined {
    const declaration = this.declarations.get(tool);
    return declaration === undefined
      ? undefined
      : { verb: declaration.verb, subject: resolveSubject(declaration, args) };
  }

  begin(id: string, tool: string, args?: unknown): boolean {
    const phrase = this.phrase(tool, args);
    if (phrase === undefined) return false;
    const intent = extractIntent(args);
    this.live.delete(id);
    this.live.set(id, {
      id,
      tool,
      ...phrase,
      ...(intent === undefined ? {} : { intent }),
      startedAt: this.now(),
    });
    this.emit();
    return true;
  }

  update(id: string, args: unknown): void {
    const current = this.live.get(id);
    if (current === undefined) return;
    const declaration = this.declarations.get(current.tool);
    if (declaration === undefined) return;
    const subject = resolveSubject(declaration, args);
    const intent = extractIntent(args);
    if (subject === "" || (subject === current.subject && intent === current.intent)) return;
    this.live.set(id, {
      ...current,
      subject,
      ...(intent === undefined ? {} : { intent }),
    });
    this.emit();
  }

  end(id: string): void {
    if (!this.live.delete(id)) return;
    this.emit();
  }

  /** Clear live calls at a session boundary without dropping tool declarations. */
  clearLive(): void {
    if (this.live.size === 0) return;
    this.live.clear();
    this.emit();
  }

  current(): LiveActivity | undefined {
    let latest: LiveActivity | undefined;
    for (const activity of this.live.values()) latest = activity;
    return latest;
  }

  /** Number of live tool calls; the status line appends " +N" above one. */
  liveCount(): number {
    return this.live.size;
  }

  subscribe(listener: ActivityListener): () => void {
    this.listeners.add(listener);
    listener(this.current());
    return (): void => {
      this.listeners.delete(listener);
    };
  }

  reset(): void {
    const hadLive = this.live.size > 0;
    this.live.clear();
    this.declarations.clear();
    if (hadLive) this.emit();
  }

  private emit(): void {
    const current = this.current();
    for (const listener of this.listeners) listener(current);
  }
}

export const toolActivity = new ActivityService();

function compactElapsed(elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1_000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return seconds < 3_600 ? `${minutes}m` : `${Math.floor(minutes / 60)}h`;
}

function intentLabel(intent: string): string {
  const trimmed = intent.replace(/\s+/g, " ").trim();
  return trimmed === "" ? "" : cutSubject(trimmed);
}

export interface ActivityMessageOptions {
  /** Prefer the model-written intent over the derived subject (default true). */
  readonly preferIntent?: boolean;
  /** Number of other live tool calls; appends " +N" when more than zero. */
  readonly others?: number;
}

/** Fit current work into one terminal line, dropping elapsed time and subject before truncating. */
export function activityMessage(
  activity: ActivityPhrase | undefined,
  width: number,
  elapsedMs?: number,
  options: ActivityMessageOptions = {},
): string {
  const columns = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
  if (columns === 0) return "";
  if (activity === undefined) return truncateToWidth(DEFAULT_ACTIVITY, columns, "…");
  const intent = options.preferIntent === false ? "" : (activity.intent ?? "").trim();
  const labelSource = intent === undefined || intent === "" ? activity.subject : intent;
  const subject =
    labelSource === "" ? activity.verb : `${activity.verb} ${intentLabel(labelSource)}`;
  const withOthers =
    options.others !== undefined && options.others > 0 ? `${subject} +${options.others}` : subject;
  const elapsed =
    elapsedMs === undefined ? withOthers : `${withOthers} · ${compactElapsed(elapsedMs)}`;
  for (const candidate of [elapsed, withOthers, activity.verb]) {
    if (visibleWidth(candidate) <= columns) return candidate;
  }
  return truncateToWidth(activity.verb, columns, "…");
}
