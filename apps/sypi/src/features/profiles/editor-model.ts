import type { ProfileEditorConfig } from "../../config/domains/profile-editor.ts";
import type { ProfileAdmin } from "../../runtime/profile-admin.ts";
import type { Starter } from "../../runtime/grants.ts";
import type { ImportView } from "../../runtime/profile-transfer.ts";
import type { DraftResult, ProfileDraft, SectionId } from "../../runtime/profile-editor.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { draftOf, START, type EditorState } from "./editor-state.ts";
import { chosen, moved, toggled } from "./sources-model.ts";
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

export type { EditorState, Preview } from "./editor-state.ts";

export interface EditorPage {
  readonly state: Store<EditorState>;
  rows(): Row[];
  draft(): ProfileDraft | undefined;
  open(): Promise<void>;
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
  /** The starters a new profile may start from, the blank choice first. */
  starters(): readonly (Starter | "none")[];
  /** Move the starter choice of the field that names a new profile. */
  moveStarter(delta: number): void;
  chooseStarter(at: number): void;
  /** Grant what the starter profile just made asks for. */
  confirmStarter(): Promise<void>;
}

/**
 * What the runtime Profiles page does. Every edit goes to the runtime's draft of the selected
 * profile and comes back as that draft; nothing is saved until `save`, a refusal leaves the
 * draft as it was, and a save the runtime refuses keeps the edits.
 */
export function createEditorPage(deps: {
  readonly admin: ProfileAdmin;
  readonly config: () => ProfileEditorConfig;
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
    if (state.get().selected === id) applied(result);
  };
  const select = async (id: string): Promise<void> => {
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

  const commit = async (): Promise<void> => {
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
    if (target === "import") {
      const previewed = await transfer.previewImport(value.trim());
      if (!previewed.ok) return refused(previewed.reason);
      patch({
        preview: { kind: "import", path: value.trim(), view: previewed.value },
      });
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

  const activate = async (): Promise<void> => {
    const { selected } = state.get();
    if (selected === "") return;
    const done = await editor.activate(selected);
    if (!done.ok) return refused(done.reason);
    await readList(selected);
    patch({ notice: fill(text().activated, { name: nameOf(selected) }) });
  };
  const startExport = async () => {
    const { selected } = state.get();
    if (selected === "") return;
    const view = await transfer.exportPreview(selected);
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
  const create = async (view: ImportView, serve: boolean, notice: string): Promise<void> => {
    const made = await transfer.confirmImport(view, text().importName, serve);
    if (!made.ok) return refused(made.reason);
    patch({ preview: undefined });
    await readList(made.value.profile.id);
    await openDraft(state.get().selected);
    patch({ notice: fill(notice, { name: made.value.profile.name }), row: 0 });
  };
  const confirmImport = async () => {
    const { preview } = state.get();
    if (preview?.kind !== "import") return;
    await create(preview.view, true, text().imported);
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
  const openSources = async () => {
    const found = await transfer.scanSources();
    if (!found.ok) return refused(found.reason);
    if (found.value.length === 0) return patch({ notice: text().noSources });
    patch({
      preview: { kind: "sources", found: found.value, checked: [], cursor: 0 },
      notice: undefined,
    });
  };
  const toggleItem = (at?: number) => {
    const { preview } = state.get();
    if (preview?.kind === "sources") patch({ preview: toggled(preview, at) });
  };
  const confirmSources = async () => {
    const { preview } = state.get();
    if (preview?.kind !== "sources") return;
    const items = chosen(preview);
    if (items.length === 0) return patch({ notice: text().noneChosen });
    const view = await transfer.previewItems(items);
    if (!view.ok) return refused(view.reason);
    await create(view.value, false, text().sourcesImported);
  };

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
      if (!(await readList())) return;
      const bound = await editor.bindings();
      if (!bound.ok) return patch({ status: "failed", notice: bound.reason });
      patch({ bindings: bound.bindings });
      await openDraft(state.get().selected);
    },
    close: () => patch({ open: false, input: undefined, preview: undefined }),
    setTab: (tab) => patch({ tab, input: undefined }),
    move(delta) {
      const s = state.get();
      if (s.preview?.kind === "sources") return patch({ preview: moved(s.preview, delta) });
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
        if (s.preview.kind === "import") return confirmImport();
        if (s.preview.kind === "sources") return confirmSources();
        if (s.preview.kind === "starter") return confirmStarter();
        return s.preview.reviewed ? undefined : reviewExport();
      }
      if (s.focus === "profiles") return activate();
      const row = rows()[s.row];
      if (row === undefined) return;
      if (row.kind === "grants") return deps.openGrants(s.selected);
      if (row.kind === "transfer") return startExport();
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
        patch({
          confirmDelete: s.selected,
          notice: fill(text().confirmDelete, { name: nameOf(s.selected) }),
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
    startExport,
    reviewExport,
    confirmImport,
    openSources,
    toggleItem,
    confirmSources,
    closePreview() {
      const { preview } = state.get();
      patch({
        preview: undefined,
        ...(preview?.kind === "export"
          ? {}
          : preview?.kind === "starter"
            ? { notice: fill(text().starterKept, { name: nameOf(preview.profileId) }) }
            : { notice: text().importCancelled }),
      });
    },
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
    confirmStarter,
  };
}
