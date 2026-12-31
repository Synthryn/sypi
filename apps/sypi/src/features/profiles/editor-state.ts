import type { Binding, ProfileDraft, ProfileSummary } from "../../runtime/profile-editor.ts";
import type { ExportView, ImportView } from "../../runtime/profile-transfer.ts";
import type { ImportTreeState } from "../onboarding/import-tree.ts";
import type { StarterOffer } from "../../runtime/grants.ts";
import type { Target } from "./editor-rows.ts";
import type { EditorPage } from "./editor-page.ts";

export type Preview =
  | {
      readonly kind: "export";
      readonly profileId: string;
      readonly view: ExportView;
      /** The warnings were read and the document is shown. */
      readonly reviewed: boolean;
    }
  | {
      readonly kind: "import";
      readonly view: ImportView;
      /** The sheet the items were checked on: cancelling goes back to it, and the served profile stays. */
      readonly sources?: ImportTreeState;
    }
  /** A starter made this profile; nothing is granted until the person confirms its offer. */
  | { readonly kind: "starter"; readonly profileId: string; readonly offer: StarterOffer }
  /** Other tools' files found on this machine: the checked ones become a disabled copy. */
  | ({ readonly kind: "sources" } & ImportTreeState);

export const isExportPreview = (
  preview: Preview | undefined,
): preview is Extract<Preview, { kind: "export" }> => preview?.kind === "export";

export interface EditorState {
  readonly open: boolean;
  readonly tab: "runtime" | "client";
  readonly status: "idle" | "loading" | "ready" | "failed";
  readonly profiles: readonly ProfileSummary[];
  /** The profile the runtime serves. */
  readonly active: string | undefined;
  readonly selected: string;
  /** Every draft read so far: unsaved edits survive selecting another profile or closing the page. */
  readonly drafts: Readonly<Record<string, ProfileDraft>>;
  readonly bindings: readonly Binding[];
  readonly focus: "profiles" | "rows";
  readonly row: number;
  /** What the field at the top is editing, and the text in it. */
  readonly input:
    | {
        readonly target: Target;
        readonly text: string;
        /** Index into the starters of a new profile; 0 is the blank choice. */
        readonly starter: number;
      }
    | undefined;
  /** The profile a second delete key press would delete. */
  readonly confirmDelete: string | undefined;
  readonly preview: Preview | undefined;
  /** A preview is being read from the runtime: Escape cancels it instead of leaving the page. */
  readonly previewLoading: boolean;
  /** The export preview is being read: its button shows that it is busy. */
  readonly exporting: boolean;
  /** A profile is being created or copied: the one shown is still the old one, so it cannot be used. */
  readonly creating: boolean;
  readonly notice: string | undefined;
}

export const draftOf = (s: EditorState): ProfileDraft | undefined => s.drafts[s.selected];

export const START: EditorState = {
  open: false,
  tab: "runtime",
  status: "idle",
  profiles: [],
  active: undefined,
  selected: "",
  drafts: {},
  bindings: [],
  focus: "profiles",
  row: 0,
  input: undefined,
  confirmDelete: undefined,
  preview: undefined,
  previewLoading: false,
  exporting: false,
  creating: false,
  notice: undefined,
};

/** What acts on the selected profile, or starts another one: the selection is old while one is made. */
const SELECTED_ACTIONS = [
  "use",
  "enter",
  "startInput",
  "link",
  "save",
  "discard",
  "requestDelete",
  "startExport",
] as const;

/** The page whose selected-profile actions do nothing while `creating`; the view disables them too. */
export function idleWhileCreating(creating: () => boolean, page: EditorPage): EditorPage {
  const guarded: Record<string, unknown> = { ...page };
  for (const key of SELECTED_ACTIONS) {
    const run: (...args: never[]) => unknown = page[key];
    guarded[key] = (...args: never[]) => (creating() ? undefined : run(...args));
  }
  return guarded as unknown as EditorPage;
}
