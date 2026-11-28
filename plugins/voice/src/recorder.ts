const SESSIONS = 16;
const REPLIES = 8;
const MAX_TEXT = 40_000;

/**
 * The assistant messages the request hook has seen, per session, in memory only. A reply reaches the
 * hook when the next model request starts, so the newest reply of a finished run is not here yet.
 */
export class Recorder {
  private readonly sessions = new Map<string, string[]>();

  messages(sessionId: string, messages: readonly { role: string; text: string }[]): void {
    const replies = messages
      .filter(({ role, text }) => role === "assistant" && text.trim() !== "")
      .map(({ text }) => text.slice(0, MAX_TEXT))
      .slice(-REPLIES);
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
