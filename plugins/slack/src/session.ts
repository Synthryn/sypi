import type { Configuration } from "./config.ts";
import type { Channel } from "./models.ts";
import type { Staged } from "./writes.ts";

/** One message as the panel and the read tools show it: plain words, names looked up. */
export interface Line {
  readonly ts: string;
  /** The thread the message replies in, or its own ts when it starts one. */
  readonly thread: string;
  readonly channelId: string;
  readonly channelName: string;
  readonly who: string;
  readonly when: string;
  readonly body: string;
  readonly replies: number;
}
/** What the panel shows besides the channel list: a channel, a thread or search hits. */
export interface Opened {
  readonly kind: "channel" | "thread" | "search";
  readonly title: string;
  /** The search words, for a search. */
  readonly query: string;
  readonly channelId: string;
  /** The thread's first message, for a thread. */
  readonly thread: string;
  readonly lines: readonly Line[];
  /** Slack has more than the lines shown. */
  readonly more: boolean;
}
/** Text the person asked to share, waiting for a channel to be picked. */
export interface Draft {
  readonly text: string;
  readonly code: boolean;
}

export interface WriteOutcome {
  readonly status: "posted" | "discarded" | "failed" | "expired";
  readonly message: string;
}
export interface Pending {
  readonly staged: Staged;
  readonly config: Configuration;
  /** Settles the waiting tool call; absent for a message the panel itself proposed. */
  readonly decide: ((outcome: WriteOutcome) => void) | undefined;
}
/** What a session's panel shows; it outlives the runs that publish it. */
export interface Session {
  notice: string;
  channels: readonly Channel[] | undefined;
  opened: Opened | undefined;
  draft: Draft | undefined;
  /** What the person typed in the panel's message field. */
  compose: string;
  readonly pending: Map<string, Pending>;
}
