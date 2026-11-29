const SESSIONS = 16;
const MAX_TEXT = 40_000;

/** The newest assistant reply of each session, in memory only. */
export class Recorder {
  private readonly replies = new Map<string, string>();

  reply(sessionId: string, text: string): void {
    if (text.trim() === "") return;
    this.replies.delete(sessionId);
    this.replies.set(sessionId, text.slice(0, MAX_TEXT));
    for (const oldest of [...this.replies.keys()].slice(
      0,
      Math.max(0, this.replies.size - SESSIONS),
    ))
      this.replies.delete(oldest);
  }

  last(sessionId: string): string | undefined {
    return this.replies.get(sessionId);
  }
}
