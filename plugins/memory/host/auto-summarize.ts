import {
  expectSessionList,
  expectSessionTranscript,
  listSessions,
  readSession,
  toHostJson,
  type PluginHostObserveParams,
} from "@synthryn/sypi/sdk/host";
import { type Port } from "./recall.ts";

const KEY = "summarized-sessions";
/** Session ids remembered as summarized; the oldest are forgotten first (they are far outside the listing). */
const KEEP_IDS = 200;
/** The listing is newest first and holds at most this many sessions. */
const LISTED = 32;
const TRANSCRIPT_CHARS = 8000;
const MAX_SUMMARY = 1200;
/** Time one model call may need (the runtime's 20 s default cap) with margin; no new session starts with less left. */
const STEP_MS = 22_000;
const NOTHING = "NONE";
const PROMPT =
  "Below is the text of one earlier coding session between a user and an assistant. Write one short " +
  "memory (under 800 characters, plain prose or a short list) with the durable facts worth keeping " +
  "for future sessions: the user's preferences, project conventions, decisions and lessons. Leave " +
  "out one-off task details and anything secret. If nothing is worth keeping, answer exactly " +
  `${NOTHING}.\n\n## Session`;

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40);

/**
 * `autoSummarize` (off by default): once per process, at the first finished run, turns the profile's
 * recent past sessions that were not summarized yet into memories, at most `autoSummarizeMax`, each
 * through one `model.background` call to the `memory` role. Each memory's id and source name the
 * session it came from. A session counts as summarized once its model answered (even `NONE`), and is
 * remembered in managed state, so it is never summarized twice. Any failure ends the pass for this
 * process without marking anything.
 */
export class AutoSummarize {
  private done = false;
  private running = false;
  constructor(private readonly port: Port) {}

  async observe(params: PluginHostObserveParams): Promise<void> {
    const { event, origin, occurrenceId, remainingMs } = params;
    if (
      this.done ||
      this.running ||
      event.phase !== "run.settled" ||
      event.context.kind !== "operation" ||
      origin.profileId !== this.port.instance.profileId
    )
      return;
    const { scope } = event.context;
    const config = await this.port.settings(occurrenceId, scope);
    if (!config.autoSummarize) return;
    // Not even one step fits in the observer's time: do not list sessions every turn to no avail.
    if (remainingMs < STEP_MS + 2000) {
      this.done = true;
      return;
    }
    this.running = true;
    const until = Date.now() + remainingMs;
    const left = () => until - Date.now();
    const effect = (spec: Parameters<Port["effect"]>[1]) =>
      this.port.effect(occurrenceId, spec, Math.min(STEP_MS, left() - 1000));
    try {
      const known = await this.known(occurrenceId);
      const pending = expectSessionList(await effect(listSessions(LISTED))).sessions.filter(
        (session) =>
          session.turns > 0 && session.id !== scope.sessionId && !known.includes(session.id),
      );
      let summarized = 0;
      for (const session of pending) {
        if (summarized >= config.autoSummarizeMax) break;
        if (left() < STEP_MS + 2000) {
          // Nothing done yet: the listing alone used the time, so stop for this start.
          if (summarized === 0) this.done = true;
          return; // otherwise the next run settling continues the pass
        }
        const transcript = expectSessionTranscript(
          await effect(readSession(session.id, TRANSCRIPT_CHARS)),
        );
        const answer = (await effect({
          kind: "model.background",
          role: "memory",
          text: `${PROMPT}\n${transcript.title ? `Title: ${transcript.title}\n` : ""}${transcript.text}`,
          maxOutputTokens: 400,
        })) as { text?: unknown };
        const text = (typeof answer.text === "string" ? answer.text : "").trim();
        if (text && text !== NOTHING) {
          const written = await this.port.write(
            occurrenceId,
            scope,
            {
              id: `session-${slug(session.id)}`,
              text: text.slice(0, MAX_SUMMARY),
              source: `auto-summarize: session ${session.id}`.slice(0, 1024),
            },
            () => true,
          );
          if ((JSON.parse(written.result) as { kind?: string }).kind !== "written") {
            this.done = true;
            return;
          }
        }
        known.push(session.id);
        await this.remember(occurrenceId, known);
        summarized++;
      }
      this.done = true;
    } catch {
      // No retry storm: a missing capability, model or room ends the pass until the next start.
      this.done = true;
    } finally {
      this.running = false;
    }
  }

  private async known(occurrenceId: string): Promise<string[]> {
    const stored = (await this.port.effect(occurrenceId, { kind: "state.read", key: KEY })) as {
      revision: string | null;
      value?: unknown;
    };
    return stored.revision !== null && Array.isArray(stored.value)
      ? stored.value.filter((id): id is string => typeof id === "string")
      : [];
  }

  private async remember(occurrenceId: string, ids: readonly string[]) {
    const stored = (await this.port.effect(occurrenceId, { kind: "state.read", key: KEY })) as {
      revision: string | null;
    };
    await this.port.effect(occurrenceId, {
      kind: "state.compare-exchange",
      key: KEY,
      expectedRevision: stored.revision,
      value: toHostJson(ids.slice(-KEEP_IDS)),
    });
  }
}
