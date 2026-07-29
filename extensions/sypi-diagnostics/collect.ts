/**
 * sypi-diagnostics/collect — the session's in-memory counters.
 *
 * Nothing here is durable: counters live for the session, are bounded, and are
 * discarded whenever a flush does not go out. There is no spool on disk and no
 * retry list, so a machine that cannot reach the endpoint accumulates nothing.
 */
import { MAX_QUEUED_ERRORS } from "./limiter.ts";
import {
  admitCode,
  admitFrames,
  admitMessage,
  errorName,
  type DiagnosticsError,
  type PayloadCounts,
} from "./payload.ts";

const EMPTY_COUNTS: PayloadCounts = {
  commands: new Map(),
  toolCalls: new Map(),
  toolErrors: new Map(),
  providerStatus: new Map(),
  errors: [],
};

function bump(counter: Map<string, number>, key: string): void {
  counter.set(key, (counter.get(key) ?? 0) + 1);
}

/** One session's counters, drained into a report and cleared by the same call. */
export class SessionCounts {
  private commands = new Map<string, number>();
  private toolCalls = new Map<string, number>();
  private toolErrors = new Map<string, number>();
  private providerStatus = new Map<string, number>();
  /** Keyed by class + site + frames so a repeated fault costs one entry, not many. */
  private errors = new Map<string, DiagnosticsError>();

  command(name: string): void {
    bump(this.commands, name);
  }

  toolCall(name: string): void {
    bump(this.toolCalls, name);
  }

  toolError(name: string): void {
    bump(this.toolErrors, name);
  }

  providerFailure(status: string): void {
    bump(this.providerStatus, status);
  }

  /**
   * Record a fault at a named capture site. An unrecognised site code is
   * dropped rather than passed through, and a full queue drops the capture
   * instead of growing.
   */
  error(error: unknown, code: string): void {
    const site = admitCode(code);
    if (site === undefined) return;
    const name = errorName(error);
    const frames = admitFrames(error instanceof Error ? error.stack : undefined);
    // The message stays out of the key: one throw site is one entry whether or
    // not its interpolated text varies, which is what keeps the bound tight.
    const key = `${name}|${site}|${frames.join(",")}`;
    const seen = this.errors.get(key);
    if (seen !== undefined) {
      this.errors.set(key, { ...seen, count: seen.count + 1 });
      return;
    }
    if (this.errors.size >= MAX_QUEUED_ERRORS) return;
    const message = admitMessage(error, frames);
    this.errors.set(key, {
      name,
      code: site,
      ...(message === undefined ? {} : { message }),
      frames,
      count: 1,
    });
  }

  get pending(): number {
    return (
      this.commands.size +
      this.toolCalls.size +
      this.toolErrors.size +
      this.providerStatus.size +
      this.errors.size
    );
  }

  /** Hand over everything collected so far and start again from nothing. */
  drain(): PayloadCounts {
    if (this.pending === 0) return EMPTY_COUNTS;
    const counts: PayloadCounts = {
      commands: this.commands,
      toolCalls: this.toolCalls,
      toolErrors: this.toolErrors,
      providerStatus: this.providerStatus,
      errors: [...this.errors.values()],
    };
    this.clear();
    return counts;
  }

  clear(): void {
    this.commands = new Map();
    this.toolCalls = new Map();
    this.toolErrors = new Map();
    this.providerStatus = new Map();
    this.errors = new Map();
  }
}
