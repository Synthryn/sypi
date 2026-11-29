import type { Configuration } from "./config.ts";
import type { Channel } from "./models.ts";
import type { Staged } from "./writes.ts";

/** One message as the panel and the read tool show it: plain words. */
export interface Line {
  readonly id: string;
  readonly channelId: string;
  readonly who: string;
  readonly when: string;
  readonly body: string;
  /** The thread started from the message (a channel of its own), empty when none. */
  readonly thread: string;
  readonly threadName: string;
  readonly replies: number;
}
/** What the panel shows besides the channel list: a channel or a thread. */
export interface Opened {
  readonly kind: "channel" | "thread";
  readonly title: string;
  readonly channelId: string;
  /** The channel a thread lives in, for the way back. */
  readonly parentId: string;
  readonly lines: readonly Line[];
  /** Discord may have older messages than the lines shown. */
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
