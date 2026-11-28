const PER_SESSION = 500;
const SESSIONS = 32;

/** The files the agent edited or wrote, per session, with when; kept in memory for the package's run. */
export class Recent {
  private readonly bySession = new Map<string, Map<string, number>>();

  record(sessionId: string, path: string, now: number) {
    let files = this.bySession.get(sessionId);
    if (!files) {
      files = new Map();
      this.bySession.set(sessionId, files);
      if (this.bySession.size > SESSIONS)
        this.bySession.delete(this.bySession.keys().next().value as string);
    }
    files.delete(path);
    files.set(path, now);
    if (files.size > PER_SESSION) files.delete(files.keys().next().value as string);
  }

  /** The files changed within `minutes`, newest first, with when. */
  within(sessionId: string, minutes: number, now: number): Map<string, number> {
    const found = [...(this.bySession.get(sessionId) ?? [])].filter(
      ([, at]) => now - at <= minutes * 60_000,
    );
    return new Map(found.toReversed());
  }
}
