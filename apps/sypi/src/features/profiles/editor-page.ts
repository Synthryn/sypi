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
  /** Scan the home and project for other tools' MCP servers, instructions and skills. */
  openSources(): Promise<void>;
  /** Check or uncheck an item of the sources sheet: the one under the cursor, or `at`. */
  toggleItem(at?: number): void;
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
