import type { Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";
import type { ProfileEditorConfig } from "../../config/domains/profile-editor.ts";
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
    if (state.get().previewLoading) patch({ previewLoading: false });
  };
  /** Run a preview read; `undefined` when it was cancelled meanwhile (a reply is never `undefined`). */
  const reading = async <T>(work: () => Promise<T>): Promise<T | undefined> => {
    const mine = ++latest;
    patch({ previewLoading: true });
    try {
      const value = await work();
      return mine === latest ? value : undefined;
    } finally {
      if (mine === latest) patch({ previewLoading: false });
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
