const SESSIONS = 16;
const REPLIES = 8;
const MAX_TEXT = 40_000;

/**
 * The assistant replies seen per session, in memory only. The commit observer gives each reply as it
 * is written; the request hook gives the whole history when the next request starts.
 */
export class Recorder {
  private readonly sessions = new Map<string, string[]>();

  messages(sessionId: string, messages: readonly { role: string; text: string }[]): void {
    this.keep(
      sessionId,
      messages
        .filter(({ role, text }) => role === "assistant" && text.trim() !== "")
        .map(({ text }) => text.slice(0, MAX_TEXT)),
    );
  }

  /** A reply that was just committed: the newest one. */
  reply(sessionId: string, text: string): void {
    if (text.trim() === "") return;
    this.keep(sessionId, [...(this.sessions.get(sessionId) ?? []), text.slice(0, MAX_TEXT)]);
  }

  private keep(sessionId: string, all: readonly string[]): void {
    const replies = all.slice(-REPLIES);
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, replies);
    for (const oldest of [...this.sessions.keys()].slice(
      0,
      Math.max(0, this.sessions.size - SESSIONS),
    ))
      this.sessions.delete(oldest);
  }

  lastReply(sessionId: string): string | undefined {
    return this.sessions.get(sessionId)?.at(-1);
  }
}
