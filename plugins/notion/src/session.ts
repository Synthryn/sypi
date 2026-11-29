import type { Hit } from "./api.ts";
import type { Configuration } from "./config.ts";
import type { Segment } from "./markdown.ts";
import type { DatabaseDoc, PageDoc } from "./read.ts";
import type { Staged } from "./writes.ts";

export interface WriteOutcome {
  readonly status: "posted" | "discarded" | "failed" | "expired";
  readonly message: string;
}
export interface Pending {
  readonly staged: Staged;
  readonly config: Configuration;
  /** Settles the waiting tool call; absent for a change the panel itself proposed. */
  readonly decide: ((outcome: WriteOutcome) => void) | undefined;
}
/** A page open in the panel: its content already split into the parts the panel shows one at a time. */
export interface OpenPage {
  readonly kind: "page";
  readonly doc: PageDoc;
  readonly parts: readonly (readonly Segment[])[];
  part: number;
}
export interface OpenDatabase {
  readonly kind: "database";
  readonly doc: DatabaseDoc;
  /** The filter fields as typed. */
  property: string;
  value: string;
}
/** A draft the person is writing: text appended to the open page, or a new page. */
export interface Compose {
  readonly mode: "append" | "create";
  /** The page or database it goes to; for a new page, undefined means the package's `parent` setting. */
  readonly target: { readonly id: string; readonly title: string } | undefined;
  title: string;
  body: string;
}
/** What a session's panel shows; it outlives the runs that publish it. */
export interface Session {
  notice: string;
  query: string;
  hits: readonly Hit[] | undefined;
  opened: OpenPage | OpenDatabase | undefined;
  compose: Compose | undefined;
  readonly pending: Map<string, Pending>;
}
