import type { SypiConfig } from "../../config/schema.ts";
import { onFrame } from "../../state/frame.ts";
import type { AppStore, Stage } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { CONNECTING_SESSION } from "../../runtime/pending.ts";
import { selectMessageIds, selectWaiting } from "../../state/selectors.ts";
import type { Store } from "../../state/create-store.ts";
import { scaledMs } from "../../ui/motion.ts";
import { ease } from "./easing.ts";

/** A session that appears with this many messages or fewer has just begun; more is a history. */
const FIRST_MESSAGES = 2;

export interface StageDeps {
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly config: Store<SypiConfig>;
  /** Test seams: the clock and the frame scheduler. */
  readonly now?: () => number;
  readonly frame?: (job: () => void) => () => void;
}

/**
 * Keeps `app.stage` true to the conversation: on the landing (progress 0) while the active session
 * has no messages and the landing is on, on the conversation (progress 1, then absent) otherwise.
 * Between the two the progress runs from one to the other over the configured time and curve, one
 * step per client frame; nothing is scheduled while it rests. Turning the animation off, reduced
 * motion, or a question waiting for the person (an approval card they are about to press) switches
 * at once.
 */
export function runStage(deps: StageDeps): () => void {
  const { client, app, config } = deps;
  const now = deps.now ?? Date.now;
  const frame = deps.frame ?? onFrame;
  let progress = 1;
  let run: { from: number; to: number; start: number; duration: number } | undefined;
  let cancel: (() => void) | undefined;
  /**
   * The session on screen and how many messages it holds. The stand-in held while the runtime
   * starts is no session yet, but a message sent from it leaves the landing like any first message.
   */
  const look = (): { id: string | undefined; count: number } => {
    const state = client.get();
    const shown = state.activeSessionId;
    if (shown === undefined) return { id: undefined, count: 0 };
    const count = selectMessageIds(state, shown).length;
    return { id: shown === CONNECTING_SESSION ? undefined : shown, count };
  };
  let lastId = look().id;
  /** True while the session on screen waits for an answer: what asks for it must hold still under the pointer. */
  const waiting = (): boolean => {
    const state = client.get();
    const id = state.activeSessionId;
    return id !== undefined && selectWaiting(state, { sessionId: id });
  };

  const publish = (): void => {
    const { hero } = config.get();
    const next: Stage | undefined =
      progress >= 1 && run === undefined
        ? undefined
        : {
            progress,
            composerWidth: hero.composerWidth,
            belowShare: hero.belowShare,
            below: hero.below === "dashboard",
            artRows: hero.art === "none" ? 0 : hero.minRows + 1,
          };
    app.set((state) => {
      const was = state.stage;
      const same =
        was === next ||
        (was !== undefined &&
          next !== undefined &&
          was.progress === next.progress &&
          was.composerWidth === next.composerWidth &&
          was.belowShare === next.belowShare &&
          was.below === next.below &&
          was.artRows === next.artRows);
      return same ? state : { ...state, stage: next };
    });
  };

  const step = (): void => {
    cancel = undefined;
    if (run === undefined) return;
    const { hero } = config.get();
    const t = (now() - run.start) / run.duration;
    progress = run.from + (run.to - run.from) * ease(hero.easing, t);
    if (t >= 1) {
      progress = run.to;
      run = undefined;
    } else cancel = frame(step);
    publish();
  };

  const settle = (): void => {
    const settings = config.get();
    const { hero } = settings;
    // The move's length times the motion length (`ui.motionScale`); 0 is reduced motion or a zero scale.
    const length = scaledMs(settings, hero.durationMs);
    const { id, count } = look();
    const landing = hero.enabled && count === 0;
    const to = landing ? 0 : 1;
    // The first message of the session on screen moves. The runtime names the session as its first
    // events arrive, so a session appearing with a message or two counts; one appearing with a
    // history (a resumed session) does not, and neither does opening another session. Back onto
    // the landing of a new empty session moves only when that is asked for.
    const begun = id === lastId || (lastId === undefined && count <= FIRST_MESSAGES);
    lastId = id;
    const target = run?.to ?? progress;
    const allowed = hero.enabled && hero.transition && length > 0 && !waiting();
    if (to === target && (run === undefined || allowed)) {
      publish();
      return;
    }
    cancel?.();
    cancel = undefined;
    const animate = allowed && (to === 1 ? begun : hero.reverse);
    if (!animate) {
      progress = to;
      run = undefined;
      publish();
      return;
    }
    run = {
      from: progress,
      to,
      start: now(),
      duration: Math.max(1, length * Math.abs(to - progress)),
    };
    cancel = frame(step);
    publish();
  };

  progress = config.get().hero.enabled && look().count === 0 ? 0 : 1;
  publish();
  const stops = [client.subscribe(settle), config.subscribe(settle)];
  return () => {
    for (const stop of stops) stop();
    cancel?.();
  };
}
