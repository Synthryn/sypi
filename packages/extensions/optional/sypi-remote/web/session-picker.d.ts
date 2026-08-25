export interface SessionSummary {
  readonly [key: string]: unknown;
  readonly name?: string;
  readonly firstMessage?: string;
  readonly modified?: string;
  readonly messageCount?: number;
}

export function sessionTitle(session: SessionSummary): string;
export function sessionMetadata(session: SessionSummary): string;
