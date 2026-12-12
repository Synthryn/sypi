import type { ProfileEditorConfig } from "../../config/domains/profile-editor.ts";
import type { ProfileAdmin } from "../../runtime/profile-admin.ts";
import type { DraftResult, ProfileDraft, SectionId } from "../../runtime/profile-editor.ts";
import type { Starter } from "../../runtime/grants.ts";
import { createStore } from "../../state/create-store.ts";
import { draftOf, START, type EditorState } from "./editor-state.ts";
import {
  CONTEXT_CHOICES,
  contextChange,
  resolveProfile,
  rowsOf,
  toggledRuleFiles,
  unescapeLines,
  type Row,
  type Target,
} from "./editor-rows.ts";
import { fill } from "../../text/template.ts";
import type { EditorPage } from "./editor-page.ts";
import { attachedLoad, closedNotice, escaper, previewReads } from "./editor-reads.ts";
import { createTransferActions } from "./editor-transfer.ts";

export type { EditorState, Preview } from "./editor-state.ts";

/**
 * What the runtime Profiles page does. Every edit goes to the runtime's draft of the selected
 * profile and comes back as that draft; nothing is saved until `save`, a refusal leaves the
 * draft as it was, and a save the runtime refuses keeps the edits.
 */
export function createEditorPage(deps: {
  readonly admin: ProfileAdmin;
  readonly config: () => ProfileEditorConfig;
  /** Entries of a folder the sources sheet lists before its "load more" row. */
  readonly folderRows: () => number;
  /** List the grants of a profile. */
  readonly openGrants: (profileId: string) => void;
  /** The starters on offer, as the onboarding setting lists them. */
  readonly starters: () => readonly (Starter | "none")[];
}): EditorPage {
  const { editor, transfer, grants } = deps.admin;
  const state = createStore<EditorState>(START);
  const patch = (changes: Partial<EditorState>): void =>
    state.set((s) => ({
      ...s,
      ...("confirmDelete" in changes ? {} : { confirmDelete: undefined }),
      ...changes,
    }));
  const text = (): ProfileEditorConfig => deps.config();
  const { cancelRead, reading } = previewReads(state, patch);
  const refused = (reason: string): void => patch({ notice: fill(text().refused, { reason }) });
  const rows = (): Row[] => {
    const s = state.get();
    const draft = draftOf(s);
    return draft === undefined ? [] : rowsOf(draft, s.bindings, text());
  };
  const nameOf = (id: string): string =>
    state.get().profiles.find((profile) => profile.id === id)?.name ?? id;
  const keep = (draft: ProfileDraft, notice?: string): void =>
    state.set((s) => ({
      ...s,
      drafts: { ...s.drafts, [draft.id]: draft },
      confirmDelete: undefined,
      notice,
    }));
  /** A draft the runtime sent back, or its refusal; only the profile it names is touched. */
  const applied = (result: DraftResult): boolean => {
    if (result.ok) keep(result.draft);
    else refused(result.reason);
    return result.ok;
  };

  const readList = async (prefer?: string): Promise<boolean> => {
    const listing = await editor.list();
    if (!listing.ok) {
      patch({ status: "failed", notice: listing.reason, profiles: [] });
      return false;
    }
    const ids = listing.profiles.map((profile) => profile.id);
    const current = state.get().selected;
    const selected = [prefer, current, listing.active, ids[0]].find(
      (id): id is string => id !== undefined && ids.includes(id),
    );
    patch({
      status: "ready",
      profiles: listing.profiles,
      active: listing.active,
      selected: selected ?? "",
    });
    return true;
  };
  const openDraft = async (id: string): Promise<void> => {
    if (id === "") return;
    const result = await editor.open(id);
    // Choosing a profile clears the notice, so one still showing is about this profile: an open answering late keeps it.
    if (state.get().selected !== id) return;
    if (result.ok) keep(result.draft, state.get().notice);
    else refused(result.reason);
  };
  const select = async (id: string): Promise<void> => {
    cancelRead();
    patch({
      selected: id,
      row: 0,
      input: undefined,
      preview: undefined,
      notice: undefined,
    });
    await openDraft(id);
  };

  const link = async (kind: "follow" | "freeze" | "detach"): Promise<void> => {
    const s = state.get();
    const section = rows()[s.row]?.section;
    if (section === undefined || s.selected === "") return;
    if (kind === "follow") return startInput(`follow:${section}`, "");
    applied(await editor.link(s.selected, section, { kind }));
  };
  const startInput = (target: Target, initial = ""): void =>
    patch({ input: { target, text: initial, starter: 0 }, notice: undefined });

  const cycle = async (row: Row): Promise<void> => {
    const s = state.get();
    const draft = draftOf(s);
    if (draft === undefined) return;
    if (row.id === "provider") {
      const { bindings } = s;
      if (bindings.length === 0) return patch({ notice: text().noBindings });
      const at = bindings.findIndex(
        (b) => b.credential === draft.binding?.credential && b.model === draft.binding.model,
      );
      const next = bindings[(at + 1) % bindings.length];
      if (next !== undefined) applied(await editor.select(draft.id, next.credential, next.model));
      return;
    }
    const key = row.id.slice("context.".length) as keyof typeof CONTEXT_CHOICES;
    const options: readonly string[] = CONTEXT_CHOICES[key];
    const next = options[(options.indexOf(draft.context[key]) + 1) % options.length];
    if (next !== undefined)
      applied(await editor.setContext(draft.id, { updates: { [key]: next } }));
  };

  const toggleRuleFile = async (row: Row): Promise<void> => {
    const draft = draftOf(state.get());
    if (draft === undefined) return;
    const ruleFiles = toggledRuleFiles(draft.context.ruleFiles, row.id);
    applied(await editor.setContext(draft.id, { updates: { ruleFiles } }));
  };

  /** A new profile starts on the account and model of the one in use, so it can answer at once. */
  const inheritBinding = async (id: string): Promise<void> => {
    const from = state.get().active;
    if (from === undefined) return;
    const source =
      state.get().drafts[from] ??
      (await editor.open(from).then((r) => (r.ok ? r.draft : undefined)));
    const binding = source?.binding;
    if (binding === undefined) return;
    await editor.open(id);
    const bound = await editor.select(id, binding.credential, binding.model);
    if (bound.ok) await editor.save(id);
  };

  const commitInput = async (): Promise<void> => {
    const s = state.get();
    const input = s.input;
    const draft = draftOf(s);
    if (input === undefined) return;
    const { target } = input;
    const value = input.text;
    patch({ input: undefined });
    const starter = target === "new" ? deps.starters()[input.starter] : undefined;
    if (starter !== undefined && starter !== "none") {
      const started = await grants.start(value, starter);
      if (!started.ok) return refused(started.reason);
      await readList(started.profileId);
      patch({ row: 0, focus: "rows" });
      await openDraft(started.profileId);
      patch({ preview: { kind: "starter", profileId: started.profileId, offer: started.offer } });
      return;
    }
    if (target === "new" || target === "copy") {
      const made =
        target === "new" ? await editor.create(value) : await editor.copy(s.selected, value);
      if (!made.ok) return refused(made.reason);
      if (target === "new") await inheritBinding(made.profile.id);
      await readList(made.profile.id);
      patch({ row: 0, focus: "rows" });
      await openDraft(made.profile.id);
      patch({
        notice: fill(target === "new" ? text().created : text().copied, {
          name: made.profile.name,
        }),
      });
      return;
    }
    if (target === "scan") return transfers.openSources(value.trim() || undefined);
    if (target === "import") {
      const previewed = await reading(() => transfer.previewImport(value.trim()));
      if (previewed === undefined) return;
      if (!previewed.ok) return refused(previewed.reason);
      patch({ preview: { kind: "import", path: value.trim(), view: previewed.value } });
      return;
    }
    if (draft === undefined) return;
    if (target === "name") applied(await editor.rename(draft.id, value));
    else if (target === "instructions")
      applied(await editor.setInstructions(draft.id, unescapeLines(value)));
    else if (target === "skills")
      applied(
        await editor.setSkills(
          draft.id,
          value
            .split(",")
            .map((part) => part.trim())
            .filter((part) => part !== ""),
        ),
      );
    else if (target.startsWith("context:"))
      applied(await editor.setContext(draft.id, contextChange(target.slice(8), value)));
    else if (target.startsWith("package:")) {
      const entry = draft.packages[Number(target.slice(8))];
      if (entry !== undefined)
        applied(await editor.setPackage(draft.id, entry.origin, entry.packageId, value));
    } else if (target.startsWith("follow:")) {
      const from = resolveProfile(s.profiles, value);
      if (from === undefined || from === null)
        return patch({
          notice: fill(from === null ? text().ambiguousProfile : text().unknownProfile, {
            name: value,
          }),
        });
      applied(
        await editor.link(draft.id, target.slice(7) as SectionId, {
          kind: "follow",
          from,
        }),
      );
    }
  };

  // While a profile is being made the old one is still shown, so it cannot be used.
  const commit = async (): Promise<void> => {
    const target = state.get().input?.target;
    if (target !== "new" && target !== "copy") return commitInput();
    patch({ creating: true });
    await commitInput().finally(() => patch({ creating: false }));
  };
  const activate = async (): Promise<void> => {
    const { selected, creating } = state.get();
    if (selected === "" || creating) return;
    const done = await editor.activate(selected);
    if (!done.ok) return refused(done.reason);
    await readList(selected);
    patch({ notice: fill(text().activated, { name: nameOf(selected) }) });
  };
  const attached = attachedLoad(state, patch, {
    readList: () => readList(),
    bindings: () => editor.bindings(),
    openDraft,
  });
  const transfers = createTransferActions({
    admin: deps.admin,
    state,
    patch,
    text,
    folderRows: deps.folderRows,
    refused,
    nameOf,
    readList,
    openDraft,
    reading,
  });
  const close = () => (cancelRead(), patch({ open: false, input: undefined, preview: undefined }));
  const closePreview = () => (
    cancelRead(),
    patch({ preview: undefined, ...closedNotice(state.get().preview, text(), nameOf) })
  );
  return {
    state,
    rows,
    draft: () => draftOf(state.get()),
    async open() {
      patch({
        open: true,
        tab: "runtime",
        status: "loading",
        input: undefined,
        preview: undefined,
        notice: undefined,
      });
      await attached.load();
    },
    reattached: attached.reattached,
    close,
    setTab: (tab) => patch({ tab, input: undefined }),
    move(delta) {
      const s = state.get();
      if (transfers.moveRow(delta)) return;
      if (s.focus === "rows") {
        patch({ row: Math.max(0, Math.min(rows().length - 1, s.row + delta)) });
        return;
      }
      const ids = s.profiles.map((profile) => profile.id);
      const at = Math.max(0, ids.indexOf(s.selected));
      const next = ids[Math.max(0, Math.min(ids.length - 1, at + delta))];
      if (next !== undefined && next !== s.selected) void select(next);
    },
    select,
    selectRow: (row) => patch({ focus: "rows", row }),
    toggleFocus: () => patch({ focus: state.get().focus === "profiles" ? "rows" : "profiles" }),
    async enter() {
      const s = state.get();
      if (s.preview !== undefined) {
        if (s.preview.kind === "import") return transfers.confirmImport();
        if (s.preview.kind === "sources")
          return transfers.openRow() ? undefined : transfers.confirmSources();
        if (s.preview.kind === "starter") return transfers.confirmStarter();
        return s.preview.reviewed ? undefined : transfers.reviewExport();
      }
      if (s.focus === "profiles") return activate();
      const row = rows()[s.row];
      if (row === undefined) return;
      if (row.kind === "grants") return deps.openGrants(s.selected);
      if (row.kind === "transfer") return transfers.startExport();
      if (row.kind === "cycle") return cycle(row);
      if (row.kind === "toggle") return toggleRuleFile(row);
      if (row.edit !== undefined) return startInput(row.edit.target, row.edit.text);
      if (row.section !== undefined) return link("follow");
    },
    setInput: (value) => {
      const { input } = state.get();
      if (input !== undefined) state.set((s) => ({ ...s, input: { ...input, text: value } }));
    },
    commit,
    cancelInput: () => patch({ input: undefined }),
    startInput,
    link,
    async save() {
      const s = state.get();
      if (s.selected === "") return;
      const saved = await editor.save(s.selected);
      if (!saved.ok) {
        patch({ notice: fill(text().conflict, { reason: saved.reason }) });
        return;
      }
      await readList(s.selected);
      keep(saved.draft, fill(text().saved, { name: nameOf(s.selected) }));
    },
    async discard() {
      const s = state.get();
      if (s.selected === "") return;
      const result = await editor.discard(s.selected);
      if (result.ok) keep(result.draft, fill(text().discarded, { name: nameOf(s.selected) }));
      else refused(result.reason);
    },
    async requestDelete() {
      const s = state.get();
      if (s.selected === "") return;
      if (s.confirmDelete !== s.selected) {
        const pending = draftOf(s)?.name ?? nameOf(s.selected);
        patch({
          confirmDelete: s.selected,
          notice: fill(text().confirmDelete, {
            name: nameOf(s.selected),
            note: pending === nameOf(s.selected) ? "" : fill(text().renamedNote, { pending }),
          }),
        });
        return;
      }
      const name = nameOf(s.selected);
      const removed = await editor.remove(s.selected);
      if (!removed.ok) return refused(removed.reason);
      state.set((p) => ({
        ...p,
        drafts: Object.fromEntries(Object.entries(p.drafts).filter(([id]) => id !== s.selected)),
        selected: "",
      }));
      await readList();
      await openDraft(state.get().selected);
      patch({ notice: fill(text().deleted, { name }), row: 0 });
    },
    use: activate,
    ...transfers,
    escape: escaper(state, patch, close, closePreview),
    closePreview,
    starters: deps.starters,
    moveStarter(delta) {
      const { input } = state.get();
      if (input?.target !== "new") return;
      const last = deps.starters().length - 1;
      state.set((s) => ({
        ...s,
        input: { ...input, starter: Math.max(0, Math.min(last, input.starter + delta)) },
      }));
    },
    chooseStarter(at) {
      const { input } = state.get();
      if (input?.target === "new") state.set((s) => ({ ...s, input: { ...input, starter: at } }));
    },
  };
}
