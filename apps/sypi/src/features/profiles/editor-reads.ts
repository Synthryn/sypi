import type { Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";
import type { ProfileEditorConfig } from "../../config/domains/profile-editor.ts";
import type { BindingListing } from "../../runtime/profile-editor.ts";
import type { EditorState, Preview } from "./editor-state.ts";

/**
 * The reads that open a preview sheet. One still on its way counts as open, so Escape cancels it;
 * a cancelled read's reply never opens a sheet.
 */
export function previewReads(
  state: Store<EditorState>,
  patch: (changes: Partial<EditorState>) => void,
) {
  let latest = 0;
  const cancelRead = (): void => {
    latest++;
    const { previewLoading, exporting } = state.get();
    if (previewLoading || exporting) patch({ previewLoading: false, exporting: false });
  };
  /**
   * Run a preview read; `undefined` when it was cancelled meanwhile (a reply is never `undefined`).
   * Only the latest read is shown as pending, so `exporting` follows it: Escape, another read or
   * the export's own reply (or failure) all end it.
   */
  const reading = async <T>(work: () => Promise<T>, exporting = false): Promise<T | undefined> => {
    const mine = ++latest;
    patch({ previewLoading: true, exporting });
    try {
      const value = await work();
      return mine === latest ? value : undefined;
    } finally {
      if (mine === latest) patch({ previewLoading: false, exporting: false });
    }
  };
  return { cancelRead, reading };
}

/** What closing a sheet says: nothing for an export, or for a read that never became a sheet. */
export const closedNotice = (
  preview: Preview | undefined,
  text: ProfileEditorConfig,
  nameOf: (id: string) => string,
): { readonly notice?: string } =>
  preview === undefined || preview.kind === "export"
    ? {}
    : preview.kind === "starter"
      ? { notice: fill(text.starterKept, { name: nameOf(preview.profileId) }) }
      : { notice: text.importCancelled };

/**
 * Opening the page reads the catalog, then the bindings, then the selected draft. A runtime that attaches while
 * that is under way answered from the stand-in, so the load starts over; one that attaches after it failed
 * starts it again.
 */
export function attachedLoad(
  state: Store<EditorState>,
  patch: (changes: Partial<EditorState>) => void,
  steps: {
    readonly readList: () => Promise<boolean>;
    readonly bindings: () => Promise<BindingListing>;
    readonly openDraft: (id: string) => Promise<void>;
  },
) {
  let attaches = 0;
  const load = async (): Promise<void> => {
    const seen = attaches;
    if (!(await steps.readList())) return seen === attaches ? undefined : load();
    const bound = await steps.bindings();
    if (!bound.ok)
      return seen === attaches ? patch({ status: "failed", notice: bound.reason }) : load();
    patch({ bindings: bound.bindings });
    await steps.openDraft(state.get().selected);
  };
  const reattached = (): Promise<void> => {
    attaches++;
    const s = state.get();
    if (!s.open || s.status !== "failed") return Promise.resolve();
    patch({ status: "loading", notice: undefined });
    return load();
  };
  return { load, reattached };
}

/** Escape leaves the topmost layer only: the typed field, else the sheet (or its read), else the page. Reads live state: a key can land before the frame that shows the sheet. */
export const escaper =
  (
    state: Store<EditorState>,
    patch: (changes: Partial<EditorState>) => void,
    close: () => void,
    closePreview: () => void,
  ) =>
  (): void => {
    const s = state.get();
    if (s.input !== undefined) patch({ input: undefined });
    else if (s.preview !== undefined || s.previewLoading) closePreview();
    else close();
  };
