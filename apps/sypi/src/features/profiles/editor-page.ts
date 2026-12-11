import type { Starter } from "../../runtime/grants.ts";
import type { ProfileDraft } from "../../runtime/profile-editor.ts";
import type { Store } from "../../state/create-store.ts";
import type { EditorState } from "./editor-state.ts";
import type { Row, Target } from "./editor-rows.ts";

export interface EditorPage {
  readonly state: Store<EditorState>;
  rows(): Row[];
  draft(): ProfileDraft | undefined;
  open(): Promise<void>;
  /** A different runtime attached: a catalog that failed against the stand-in is read again. */
  reattached(): Promise<void>;
  close(): void;
  setTab(tab: EditorState["tab"]): void;
  move(delta: number): void;
  select(id: string): Promise<void>;
  selectRow(row: number): void;
  toggleFocus(): void;
  /** Make the selected profile the one the runtime serves. */
  use(): Promise<void>;
  /** Enter: use the selected profile, or do the selected row's primary thing. */
  enter(): Promise<void>;
  setInput(text: string): void;
  commit(): Promise<void>;
  cancelInput(): void;
  startInput(target: Target, text?: string): void;
  link(kind: "follow" | "freeze" | "detach"): Promise<void>;
  save(): Promise<void>;
  discard(): Promise<void>;
  requestDelete(): Promise<void>;
  startExport(): Promise<void>;
  reviewExport(): void;
  confirmImport(): Promise<void>;
  /**
   * Scan for other tools' MCP servers, instructions and skills: under `folder` alone, or under the
   * home and the project when it is left out.
   */
  openSources(folder?: string): Promise<void>;
  /** Check or uncheck what a row of the sources sheet holds: the highlighted one, or `at`. */
  toggleItem(at?: number): void;
  /** Open or close a folder row of the sources sheet, or load more of one. `false`: not such a row. */
  openRow(at?: number): boolean;
  /** Right opens or enters a folder of the sources sheet, Left closes it or goes up. */
  sideRow(direction: 1 | -1): boolean;
  /** Show the next entries of the folder whose "load more" row is `at`. */
  loadMore(at: number): void;
  /** Create a profile from the checked items; MCP servers stay disabled and the served profile stays. */
  confirmSources(): Promise<void>;
  closePreview(): void;
  /** Escape: leave the topmost layer only: the typed field, else the sheet (or its read), else the page. */
  escape(): void;
  /** The starters a new profile may start from, the blank choice first. */
  starters(): readonly (Starter | "none")[];
  /** Move the starter choice of the field that names a new profile. */
  moveStarter(delta: number): void;
  chooseStarter(at: number): void;
  /** Grant what the starter profile just made asks for. */
  confirmStarter(): Promise<void>;
}
