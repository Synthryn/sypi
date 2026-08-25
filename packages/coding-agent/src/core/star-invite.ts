import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** How long after an ask before the star invite may appear again. */
export const STAR_INVITE_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

/** Chance of an ask on a launch that is otherwise eligible. */
export const STAR_INVITE_ASK_PROBABILITY = 0.15;

/** Singleton state file name, stored in the agent dir (update-check.json style). */
export const STAR_INVITE_STATE_FILE = "star-invite.json";

export interface StarInviteState {
  readonly dismissed: boolean;
  readonly lastAskedAt?: number;
}

export interface StarInviteNotice {
  /** Dim centered banner line, rendered verbatim on the home surface. */
  readonly text: string;
  /** Repository URL the open action targets. */
  readonly url: string;
}

export interface StarInviteDecisionInput {
  readonly state: StarInviteState;
  /** Current time in ms since the epoch; injected so tests never touch a clock. */
  readonly now: number;
  /** Random source for the ask probability; default Math.random. */
  readonly random?: () => number;
  /** Offline gate (SYPI_OFFLINE / --offline). Default false. */
  readonly offline?: boolean;
  /** Feature gate; kept for parity with update-check, no settings toggle yet. Default true. */
  readonly enabled?: boolean;
}

export interface StarInviteDecision {
  readonly shouldAsk: boolean;
  /** State to persist after this decision; unchanged unless an ask happened. */
  readonly nextState: StarInviteState;
}

export function starInviteStatePath(agentDir: string): string {
  return join(agentDir, STAR_INVITE_STATE_FILE);
}

export function parseStarInviteState(value: unknown): StarInviteState {
  if (typeof value !== "object" || value === null) return { dismissed: false };
  const record = value as Record<string, unknown>;
  const dismissed = record.dismissed === true;
  const lastAskedAt = typeof record.lastAskedAt === "number" ? record.lastAskedAt : undefined;
  return lastAskedAt === undefined ? { dismissed } : { dismissed, lastAskedAt };
}

/**
 * Launch-time ask decision. Never asks when dismissed, offline, disabled, or
 * inside the cooldown window after the previous ask; otherwise asks with the
 * configured probability so an ask stays occasional rather than every launch.
 * Pure: every input is injected, no IO and no clock.
 */
export function decideStarInvite(input: StarInviteDecisionInput): StarInviteDecision {
  if (input.offline === true) return { shouldAsk: false, nextState: input.state };
  if (input.enabled === false) return { shouldAsk: false, nextState: input.state };
  if (input.state.dismissed) return { shouldAsk: false, nextState: input.state };
  const { lastAskedAt } = input.state;
  if (lastAskedAt !== undefined && input.now - lastAskedAt < STAR_INVITE_COOLDOWN_MS) {
    return { shouldAsk: false, nextState: input.state };
  }
  const random = input.random ?? Math.random;
  if (random() >= STAR_INVITE_ASK_PROBABILITY) {
    return { shouldAsk: false, nextState: input.state };
  }
  return { shouldAsk: true, nextState: { dismissed: false, lastAskedAt: input.now } };
}

export interface StarInviteIo {
  /** State file reads; default fs.readFileSync utf8. Missing/corrupt file → empty state. */
  readonly readFile?: (path: string) => string;
  /** State file writes; default fs.writeFileSync utf8. */
  readonly writeFile?: (path: string, contents: string) => void;
  /** Parent dir creation; default fs.mkdirSync recursive. */
  readonly mkdir?: (dir: string) => void;
}

export function readStarInviteState(
  path: string,
  readFile?: (path: string) => string,
): StarInviteState {
  const read = readFile ?? ((p: string) => readFileSync(p, "utf8"));
  try {
    return parseStarInviteState(JSON.parse(read(path)));
  } catch {
    return { dismissed: false };
  }
}

export function writeStarInviteState(
  path: string,
  state: StarInviteState,
  io: StarInviteIo = {},
): void {
  const writeFile =
    io.writeFile ?? ((p: string, contents: string) => writeFileSync(p, contents, "utf8"));
  const mkdir = io.mkdir ?? ((dir: string) => mkdirSync(dir, { recursive: true }));
  try {
    mkdir(dirname(path));
    writeFile(path, JSON.stringify(state));
  } catch {
    // Best-effort persist; a failure (read-only state dir, quota, EACCES)
    // must never surface or change the decision.
  }
}

export interface StarInviteOptions extends StarInviteIo {
  readonly cachePath: string;
  /** Banner text and link shown on the home surface when the ask lands. */
  readonly notice: StarInviteNotice;
  /** Live preference gate; default enabled. */
  readonly isEnabled?: () => boolean;
  /** Offline gate; mirrors the update-notice SYPI_OFFLINE check. Default false. */
  readonly offline?: boolean;
  /** Clock; default Date.now. */
  readonly now?: () => number;
  readonly random?: () => number;
}

/**
 * Launch-time GitHub star invite. The decision is synchronous and local: one
 * tiny JSON read plus the pure rule function, so the prompt is never delayed
 * and no network is involved anywhere in this feature.
 */
export class StarInvite {
  private decided = false;
  private current: StarInviteNotice | undefined;
  private readonly options: StarInviteOptions;

  constructor(options: StarInviteOptions) {
    this.options = options;
  }

  /** The banner fact to show, decided once per launch and undefined otherwise. */
  get value(): StarInviteNotice | undefined {
    const enabled = this.options.isEnabled?.() ?? true;
    if (!enabled) return undefined;
    if (!this.decided) {
      this.decided = true;
      const state = readStarInviteState(this.options.cachePath, this.options.readFile);
      const decision = decideStarInvite({
        state,
        now: (this.options.now ?? Date.now)(),
        random: this.options.random,
        offline: this.options.offline,
        enabled,
      });
      if (decision.shouldAsk) {
        writeStarInviteState(this.options.cachePath, decision.nextState, this.options);
        this.current = this.options.notice;
      }
    }
    return this.current;
  }

  /** Dismiss the banner for good: persists the dismissal and hides it now. */
  dismiss(): void {
    if (this.current === undefined) return;
    writeStarInviteState(this.options.cachePath, { dismissed: true }, this.options);
    this.current = undefined;
  }
}
