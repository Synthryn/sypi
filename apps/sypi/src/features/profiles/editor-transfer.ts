import type { ProfileEditorConfig } from "../../config/domains/profile-editor.ts";
import type { ProfileAdmin } from "../../runtime/profile-admin.ts";
import type { ImportView } from "../../runtime/profile-transfer.ts";
import type { Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";
import type { EditorState } from "./editor-state.ts";
import type { Sheet } from "./sources-model.ts";
import {
  activateTree,
  loadMoreTree,
  moveTree,
  pickedItems,
  pickTree,
  sideTree,
  startTree,
} from "../onboarding/import-tree.ts";

/** The export, import, sources and starter actions of the runtime Profiles page. */
export function createTransferActions(deps: {
  readonly admin: ProfileAdmin;
  readonly state: Store<EditorState>;
  readonly patch: (changes: Partial<EditorState>) => void;
  readonly text: () => ProfileEditorConfig;
  /** Entries of a folder the sources sheet lists before its "load more" row. */
  readonly folderRows: () => number;
  readonly refused: (reason: string) => void;
  readonly nameOf: (id: string) => string;
  readonly readList: (prefer?: string) => Promise<boolean>;
  readonly openDraft: (id: string) => Promise<void>;
  /** Run a preview read; `undefined` when Escape cancelled it before it answered. */
  readonly reading: <T>(work: () => Promise<T>, exporting?: boolean) => Promise<T | undefined>;
}) {
  const { transfer, grants } = deps.admin;
  const { state, patch, text, folderRows, refused, nameOf, readList, openDraft, reading } = deps;
  /** The sources sheet, if open, with `change` applied to it. */
  const sheet = (change: (open: Sheet) => Partial<Sheet> | undefined): boolean => {
    const { preview } = state.get();
    if (preview?.kind !== "sources") return false;
    const next = change(preview);
    if (next === undefined) return false;
    patch({ preview: { ...preview, ...next } });
    return true;
  };
  const startExport = async () => {
    const { selected } = state.get();
    if (selected === "") return;
    const view = await reading(() => transfer.exportPreview(selected), true);
    if (view === undefined) return;
    if (!view.ok) return refused(view.reason);
    patch({
      preview: {
        kind: "export",
        profileId: selected,
        view: view.value,
        reviewed: false,
      },
    });
  };
  const reviewExport = () => {
    const { preview } = state.get();
    if (preview?.kind === "export") patch({ preview: { ...preview, reviewed: true } });
  };
  const create = async (view: ImportView, serve: boolean): Promise<void> => {
    const made = await transfer.confirmImport(view, text().importName, serve);
    if (!made.ok) return refused(made.reason);
    patch({ preview: undefined });
    await readList(made.value.profile.id);
    await openDraft(state.get().selected);
    const notice = serve ? text().imported : text().sourcesImported;
    patch({ notice: fill(notice, { name: made.value.profile.name }), row: 0 });
  };
  const confirmImport = async () => {
    const { preview, creating } = state.get();
    if (preview?.kind !== "import" || creating) return;
    patch({ creating: true });
    await create(preview.view, preview.sources === undefined).finally(() =>
      patch({ creating: false }),
    );
  };
  const confirmStarter = async (): Promise<void> => {
    const { preview } = state.get();
    if (preview?.kind !== "starter") return;
    const granted = await grants.confirm(preview.offer);
    if (!granted.ok) return refused(granted.reason);
    patch({
      preview: undefined,
      notice: fill(text().starterGranted, { name: nameOf(preview.profileId) }),
    });
  };
  const openSources = async (folder?: string) => {
    const found = await reading(() => transfer.scanSources(folder));
    if (found === undefined) return;
    if (!found.ok) return refused(found.reason);
    if (found.value.length === 0) return patch({ notice: text().noSources });
    patch({
      preview: { kind: "sources", ...startTree(found.value) },
      notice: undefined,
    });
  };
  /** Space or a click: check or uncheck what the row holds; a blocked item says why. */
  const toggleItem = (at?: number): void => {
    let blocked: string | undefined;
    sheet((open) => {
      const picked = pickTree(open, folderRows(), at);
      blocked = picked.blocked;
      return picked.change;
    });
    if (blocked !== undefined) refused(blocked);
  };
  /** A folder row opens or closes, "load more" shows the next entries. `false`: not such a row. */
  const openRow = (at?: number): boolean => sheet((open) => activateTree(open, folderRows(), at));
  /** Up or Down in the sheet. `false`: no sheet is open. */
  const moveRow = (delta: number): boolean => sheet((open) => moveTree(open, folderRows(), delta));
  const sideRow = (direction: 1 | -1): boolean =>
    sheet((open) => sideTree(open, folderRows(), direction));
  const loadMore = (at: number): void => {
    sheet((open) => loadMoreTree(open, folderRows(), at));
  };
  const previewSources = async () => {
    const { preview } = state.get();
    if (preview?.kind !== "sources") return;
    const items = pickedItems(preview);
    if (items.length === 0) return patch({ notice: text().noneChosen });
    const view = await reading(() => transfer.previewItems(items));
    if (view === undefined) return;
    if (!view.ok) return refused(view.reason);
    const { kind: _kind, ...sources } = preview;
    patch({ preview: { kind: "import", view: view.value, sources }, notice: undefined });
  };

  return {
    startExport,
    reviewExport,
    confirmImport,
    confirmStarter,
    openSources,
    toggleItem,
    moveRow,
    openRow,
    sideRow,
    loadMore,
    previewSources,
  };
}
