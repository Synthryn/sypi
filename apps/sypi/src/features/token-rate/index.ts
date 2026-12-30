import { everyShared } from "../../state/frame.ts";
import type { ClientState } from "../../state/client-store.ts";
import type { Feature } from "../feature.ts";
import type { SegmentRender } from "../statusline/segments.ts";
import { createRateMeter } from "./meter.ts";

/** How often the figure refreshes while a reply streams. */
const REFRESH_MS = 500;

export interface TokenRateDeps {
  readonly now?: () => number;
  /** Runs `tick` every `ms` until the returned function is called. */
  readonly every?: (tick: () => void, ms: number) => () => void;
}

const defaultEvery: NonNullable<TokenRateDeps["every"]> = (tick, ms) => everyShared(ms, tick);

/** The run now streaming in the active session, with its answer text so far. */
function liveRun(state: ClientState): { readonly id: string; readonly text: string } | undefined {
  const sessionId = state.activeSessionId;
  const id =
    sessionId === undefined ? undefined : state.entities.sessions[sessionId]?.runIds.at(-1);
  if (id === undefined || state.entities.runs[id]?.status !== "running") return undefined;
  return { id, text: state.entities.blocks[`assistant-${id}:text`]?.text ?? "" };
}

/**
 * The `tokrate` status segment: tokens a second of the answer text while it streams. It listens to
 * the client store only while `tokenRate.statusSegment` is on.
 */
export function tokenRateFeature(deps: TokenRateDeps = {}): Feature {
  const now = deps.now ?? Date.now;
  const every = deps.every ?? defaultEvery;
  return {
    id: "token-rate",
    install({ slots, client, app, config }) {
      const meter = createRateMeter({ now });
      let runId: string | undefined;
      let seen = 0;
      let running = false;
      let figure: number | undefined;
      let stopTicking: (() => void) | undefined;
      let stopListening: (() => void) | undefined;
      let sessionId: string | undefined;
      const refresh = (): void => {
        const next = meter.rate();
        if (next === figure) return;
        figure = next;
        app.set((state) => ({ ...state }));
      };
      const stopRun = (): void => {
        stopTicking?.();
        stopTicking = undefined;
        if (!running) return;
        running = false;
        figure = meter.last();
        app.set((state) => ({ ...state }));
      };
      const observe = (): void => {
        const state = client.get();
        if (state.activeSessionId !== sessionId) {
          // Another session's speed is never this session's figure.
          sessionId = state.activeSessionId;
          stopTicking?.();
          stopTicking = undefined;
          running = false;
          runId = undefined;
          seen = 0;
          meter.reset();
          if (figure !== undefined) {
            figure = undefined;
            app.set((s) => ({ ...s }));
          }
        }
        const live = liveRun(state);
        if (live === undefined) return stopRun();
        if (live.id !== runId) {
          runId = live.id;
          seen = 0;
          meter.reset();
          figure = undefined;
        }
        if (!running) {
          running = true;
          stopTicking = every(refresh, REFRESH_MS);
        }
        // A shorter text is a new block, not negative speed.
        if (live.text.length > seen) meter.feed(Buffer.byteLength(live.text.slice(seen)));
        seen = live.text.length;
      };
      const sync = (): void => {
        const wanted = config.get().tokenRate.statusSegment;
        if (wanted && stopListening === undefined) {
          stopListening = client.subscribe(observe);
          observe();
        } else if (!wanted && stopListening !== undefined) {
          stopListening();
          stopListening = undefined;
          stopRun();
          runId = undefined;
          meter.reset();
          figure = undefined;
        }
      };
      const segment: SegmentRender = ({ config: shown }) => {
        if (!running && shown.tokenRate.idle === "hidden") return null;
        return figure === undefined ? null : `live ~${figure} tok/s`;
      };
      slots.declare("statusline.segment.tokrate", segment);
      const stopConfig = config.subscribe(sync);
      sync();
      return () => {
        stopConfig();
        stopListening?.();
        stopTicking?.();
      };
    },
  };
}
