import type { SessionForkLink } from "../../runtime/fork-control.ts";
import type { LibraryConfig } from "../../config/domains/library.ts";
import type { LibrarySession } from "../../runtime/control.ts";
import type { Store } from "../../state/create-store.ts";
import type { SessionPreview } from "./preview.ts";
import type { SavedView } from "./recorded.ts";

export type LibraryOrder = LibraryConfig["order"];
export type LibraryView = LibraryConfig["view"];
export type LibraryScope = LibraryConfig["scope"];

export interface LibraryState {
  readonly open: boolean;
  readonly status: "loading" | "ready" | "unavailable";
  readonly sessions: readonly LibrarySession[];
  readonly query: string;
  readonly order: LibraryOrder;
  readonly view: LibraryView;
  /** Whose sessions are listed: the open profile's or every profile's. */
  readonly scope: LibraryScope;
  /** The session whose opening waits for a second Enter because it belongs to another profile. */
  readonly confirming: string | undefined;
  /** Id of the selected session. */
  readonly selected: string | undefined;
  /** The new name being typed; `undefined` while browsing. */
  readonly renaming: string | undefined;
  /** The path of a session file being typed for import; `undefined` while not importing. */
  readonly importing: string | undefined;
  /** The last refusal or failure, until the next change. */
  readonly notice: string | undefined;
  /** A deletion waiting for the user's answer: the sessions it would remove and whether it is "delete all". */
  readonly deleting: { readonly ids: readonly string[]; readonly all: boolean } | undefined;
  /** Ids of the sessions marked for a change to several at once. */
  readonly marked: ReadonlySet<string>;
  /** The saved admission browser or saved-message search while one is open. */
  readonly saved: SavedView | undefined;
  /** Sessions the runtime found under the profile and state words of the search; see `matchingFor`. */
  readonly matching: ReadonlySet<string> | undefined;
  /** The profile and state words `matching` answers; a different search makes it stale. */
  readonly matchingFor: string | undefined;
  /** The runtime is still answering the profile and state words. */
  readonly filtering: boolean;
  /** Where each forked session came from, by session id. */
  readonly forks: ReadonlyMap<string, SessionForkLink>;
  /** The user's choice to show or hide the preview; `undefined` follows the screen width and settings. */
  readonly peek: boolean | undefined;
  /** The previews read since the library opened, by session id. */
  readonly previews: ReadonlyMap<string, SessionPreview>;
}

export interface Library {
  readonly state: Store<LibraryState>;
  /** The listed sessions under the current search, view and order; pinned ones first. */
  visible(state?: LibraryState): readonly LibrarySession[];
  open(): Promise<void>;
  close(): void;
  setQuery(query: string): void;
  move(delta: number): void;
  select(id: string): void;
  setView(view: LibraryView): void;
  cycleView(): void;
  toggleScope(): void;
  /** Whether the scope lists the session: any under "all", else the open profile's and unplaced ones (all while none is open). */
  inScope(session: LibrarySession, state?: LibraryState): boolean;
  toggleOrder(): void;
  togglePin(): Promise<void>;
  toggleArchive(): Promise<void>;
  /** Shows or hides the preview; `shownNow` is what the screen shows at the moment. */
  togglePreview(shownNow: boolean): void;
  /** Reads the last messages of a session for its preview, once per opening. */
  loadPreview(id: string): Promise<void>;
  /** Asks to delete the selected session or the marked ones (deletes at once when confirming is off). */
  requestDelete(): Promise<void>;
  /** Asks to delete every listed session except pinned ones and the open one. */
  requestDeleteAll(): void;
  confirmDelete(): Promise<void>;
  cancelDelete(): void;
  startRename(): void;
  setRenameText(text: string): void;
  commitRename(): Promise<void>;
  cancelRename(): void;
  /** The selected session, opened by `onOpen`; the library closes once it opened, else shows why not. */
  activate(): Promise<void>;
  /** Marks or unmarks the selected session for a change to several. */
  toggleMark(): void;
  /** Marks every listed session, or clears the marks when they all are. */
  markAll(): void;
  /** Lists the saved admissions of the selected session. */
  openAdmissions(): Promise<void>;
  /** Starts searching the saved messages of every session. */
  startSearch(): void;
  /** Shows or hides the selected saved admission's metadata. */
  previewSaved(): Promise<void>;
  /** Reads the next page of the saved list. */
  moreSaved(): Promise<void>;
  /** Leaves the saved list for the sessions. */
  back(): void;
  /** What the saved view is called. */
  savedHeading(): string;
  /** How many listed ancestors the session has: its indent. */
  startImport(): void;
  setImportText(text: string): void;
  cancelImport(): void;
  depthOf(id: string): number;
  /** The group header drawn above a session when it starts a group. */
  headerOf(id: string): string | undefined;
}
