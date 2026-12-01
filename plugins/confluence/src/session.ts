import type { Hit, Space } from "./api.ts";
import type { Segment } from "./markdown.ts";
import type { PageDoc } from "./read.ts";
import type { Staged } from "./writes.ts";

export interface WriteOutcome {
  readonly status: "posted" | "discarded" | "failed" | "expired";
  readonly message: string;
}
export interface Pending {
  readonly staged: Staged;
  /** Settles the waiting tool call; absent for a change the panel itself proposed. */
  readonly decide: ((outcome: WriteOutcome) => void) | undefined;
}
/** A page open in the panel: its content already split into the parts the panel shows one at a time. */
export interface OpenPage {
  readonly doc: PageDoc;
  readonly parts: readonly (readonly Segment[])[];
  part: number;
}
/** A draft the person is writing: text appended to the open page, or a new page. */
export interface Compose {
  readonly mode: "append" | "create";
  /** The page an append goes to, or the parent of a new page (none: the space's root). */
  readonly target: { readonly id: string; readonly title: string } | undefined;
  /** The space a new page goes in, as typed. */
  space: string;
  title: string;
  body: string;
}
/** What a session's panel shows; it outlives the runs that publish it. */
export interface Session {
  notice: string;
  /** False while the package has no destination to reach Confluence with. */
  connected: boolean;
  query: string;
  hits: readonly Hit[] | undefined;
  spaces: readonly Space[] | undefined;
  /** The space the listed pages are narrowed to, as a key. */
  space: string;
  opened: OpenPage | undefined;
  compose: Compose | undefined;
  readonly pending: Map<string, Pending>;
}
