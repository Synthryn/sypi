import { join } from "node:path";
import { CONNECTING_SESSION } from "../../runtime/pending.ts";
import type { ClientState } from "../../state/client-store.ts";
import { postNotice } from "../../state/notice.ts";
import { fill } from "../../text/template.ts";
import { parseActivity } from "../home/activity.ts";
import type { Feature } from "../feature.ts";
import type { LedgerStorage } from "../ledger/book.ts";
import { fileStorage } from "../ledger/file-storage.ts";
import { joinBlocks } from "../transcript/failure.ts";

const SNIPPET = 160;

/** The first non-empty line of the latest message with `role`, cut to a short snippet. */
function latestLine(
  state: ClientState,
  sessionId: string,
  role: "user" | "assistant",
): string | undefined {
  const ids = state.entities.sessions[sessionId]?.messageIds ?? [];
  for (const id of ids.toReversed()) {
    if (state.entities.messages[id]?.role !== role) continue;
    const line = joinBlocks(state, id)
      .split("\n")
      .find((text) => text.trim() !== "")
      ?.trim();
    if (line === undefined) continue;
    return line.length > SNIPPET ? `${line.slice(0, SNIPPET)}\u2026` : line;
  }
  return undefined;
}

export function awayText(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} d`;
}

/**
 * The recap of a session from what is already in the transcript: how long the person was away, their
 * last request and the last reply. A line whose value is missing is dropped; no model is asked.
 */
export function recapText(
  state: ClientState,
  sessionId: string,
  awayMs: number,
  template: string,
): string {
  const values = {
    away: awayText(awayMs),
    request: latestLine(state, sessionId, "user") ?? "",
    reply: latestLine(state, sessionId, "assistant") ?? "",
  };
  return template
    .split("\n")
    .filter((line) => {
      const names = [...line.matchAll(/\{(\w+)\}/gu)].map(
        (found) => found[1] as keyof typeof values,
      );
      return names.every((name) => values[name] !== "");
    })
    .map((line) => fill(line, values))
    .join("\n");
}

/**
 * Posts the recap when the active session changes to one the person last used at least
 * `session.recapAfterMinutes` ago (by the home dashboard's activity record), once its messages are
 * in the transcript.
 */
export function recapFeature(deps: {
  /** The state folder holding `home-activity.json`; without one nothing is known about past use. */
  readonly home?: string;
  readonly now?: () => number;
  readonly storage?: LedgerStorage;
}): Feature {
  return {
    id: "session-recap",
    install({ client, config }) {
      const now = deps.now ?? Date.now;
      const storage =
        deps.storage ??
        (deps.home === undefined ? undefined : fileStorage(join(deps.home, "home-activity.json")));
      let active = client.get().activeSessionId;
      let waiting: { readonly id: string; readonly away: number } | undefined;
      const stop = client.subscribe(() => {
        const state = client.get();
        const id = state.activeSessionId;
        if (id !== active) {
          active = id;
          waiting = undefined;
          const settings = config.get().session.continuity;
          const at =
            id === undefined || id === CONNECTING_SESSION || !settings.recapOnResume
              ? undefined
              : parseActivity(storage?.read())[id]?.at;
          if (
            id !== undefined &&
            at !== undefined &&
            now() - at >= settings.recapAfterMinutes * 60_000
          ) {
            waiting = { id, away: now() - at };
          }
        }
        if (waiting === undefined || waiting.id !== id) return;
        if (latestLine(state, waiting.id, "user") === undefined) return;
        const { id: target, away } = waiting;
        waiting = undefined;
        const text = recapText(state, target, away, config.get().session.continuity.recapTemplate);
        if (text !== "") postNotice(client, text);
      });
      return stop;
    },
  };
}
