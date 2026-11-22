import type { LibraryConfig } from "../../config/domains/library.ts";
import type { AdmissionRow, LibrarySession, SavedMessageHit } from "../../runtime/control.ts";
import { fill } from "../session-commands/model.ts";

/** One line of a saved list: an admission of the opened session, or a message a search found. */
export interface SavedItem {
  readonly key: string;
  readonly sessionId: string;
  readonly submissionId: string;
  readonly line: string;
  /** The admission's number (a saved message's admission). */
  readonly sequence: string;
}

/** The saved admission browser (`admissions`) or the saved-message search (`messages`). */
export interface SavedView {
  readonly kind: "admissions" | "messages";
  /** The session whose admissions are listed. */
  readonly sessionId: string;
  readonly title: string;
  readonly status: "loading" | "ready" | "failed";
  readonly items: readonly SavedItem[];
  /** Index into `items`. */
  readonly selected: number;
  /** Continues the list; `undefined` at its end. */
  readonly next: string | undefined;
  /** What was typed while searching. */
  readonly query: string;
  /** Metadata read so far, by admission; `null` where the runtime had none. Kept while browsing. */
  readonly previews: Readonly<Record<string, readonly string[] | null>>;
  /** The admission whose metadata shows under the list. */
  readonly previewing: string | undefined;
  readonly notice: string | undefined;
}

export const admissionLine = (row: AdmissionRow, ui: LibraryConfig): string =>
  fill(ui.admissionRow, {
    sequence: row.sequence,
    completion: row.completed ? ui.completed : ui.incomplete,
    profile: row.profileId,
  });

export const admissionItem = (
  sessionId: string,
  row: AdmissionRow,
  ui: LibraryConfig,
): SavedItem => ({
  key: row.submissionId,
  sessionId,
  submissionId: row.submissionId,
  line: admissionLine(row, ui),
  sequence: row.sequence,
});

export const hitItem = (
  hit: SavedMessageHit,
  sessions: readonly LibrarySession[],
  ui: LibraryConfig,
): SavedItem => ({
  key: `${hit.submissionId}:${hit.sequence}`,
  sessionId: hit.sessionId,
  submissionId: hit.submissionId,
  line: fill(ui.searchHit, {
    kind: hit.kind === "user" ? ui.userKind : ui.assistantKind,
    excerpt: hit.excerpt.replace(/\s+/gu, " "),
    session: sessions.find((session) => session.id === hit.sessionId)?.title ?? hit.sessionId,
    sequence: hit.sequence,
  }),
  sequence: hit.sequence,
});

export const emptyView = (
  kind: SavedView["kind"],
  sessionId: string,
  title: string,
): SavedView => ({
  kind,
  sessionId,
  title,
  status: kind === "admissions" ? "loading" : "ready",
  items: [],
  selected: 0,
  next: undefined,
  query: "",
  previews: {},
  previewing: undefined,
  notice: undefined,
});
