import { join } from "node:path";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { ChangesReviewConfig } from "../../config/domains/changes-review.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { addNote, annotate, canAnnotate, type Target } from "../annotate/index.tsx";
import type { LedgerStorage } from "../ledger/book.ts";
import { fileStorage } from "../ledger/file-storage.ts";
import { replaceDraft } from "../context-menu/draft.ts";
import type { Copy } from "../tool-cards/copy.ts";
import { PANES_NVIM } from "../panes/model.ts";
import { selectReview, type ReviewFile, type ReviewHunk } from "./model.ts";
import { planRevert, writeRevert } from "./revert.ts";
import { fill } from "../../text/template.ts";

export type Decision =
  | { readonly kind: "kept" }
  | { readonly kind: "reverted" }
  | { readonly kind: "revert-failed"; readonly reason: string };

export interface ReviewState {
  readonly open: boolean;
  /** The selected file and the index of the selected change in it; clamped to what exists. */
  readonly path: string | undefined;
  readonly hunk: number;
  readonly decisions: Readonly<Record<string, Decision>>;
  /** The line under the changes: what the last action did or why it refused. */
  readonly notice: string;
}

const CLOSED: ReviewState = { open: false, path: undefined, hunk: 0, decisions: {}, notice: "" };

export interface Selection {
  readonly file: ReviewFile;
  readonly fileIndex: number;
  readonly hunk: ReviewHunk;
  readonly hunkIndex: number;
}

/** What the state points at in `files`, falling back to the first file and change when it points at nothing. */
export function selectionOf(
  files: readonly ReviewFile[],
  state: Pick<ReviewState, "path" | "hunk">,
): Selection | undefined {
  const found = files.findIndex((file) => file.path === state.path);
  const fileIndex = found < 0 ? 0 : found;
  const file = files[fileIndex];
  if (file === undefined) return undefined;
  const hunkIndex = Math.min(Math.max(0, state.hunk), file.hunks.length - 1);
  const hunk = file.hunks[hunkIndex];
  return hunk === undefined ? undefined : { file, fileIndex, hunk, hunkIndex };
}

/** The lines of a change as a note target: each numbered by its place in the file after the edit; removed lines have no number. */
export function diffTarget(path: string, hunk: ReviewHunk): Target {
  let next = hunk.line;
  const numbers = hunk.lines.map((line) => {
    if (line.startsWith("-") || next === undefined) return null;
    next += 1;
    return next - 1;
  });
  return { where: path, lines: hunk.lines, numbers };
}

export const diffText = (hunk: ReviewHunk): string => [hunk.header, ...hunk.lines].join("\n");

export interface Review {
  readonly state: Store<ReviewState>;
  /** Opens the page on `path` (the first changed file without one). */
  open(path?: string): void;
  close(): void;
  select(path: string, hunk: number): void;
  moveFile(delta: -1 | 1): void;
  /** One change on; past the end of a file it goes to the neighbouring file. */
  moveHunk(delta: -1 | 1): void;
  keep(): void;
  /** Press once to be asked, again on the same change to write the file. */
  revert(): void;
  copy(write: Copy): void;
  openEditor(): Promise<void>;
  rework(): void;
  annotate(): Promise<void>;
}

/** The control, with a deleted session's kept and reverted marks (they name its files) dropped with it. */
export function forgettingMarks(control: RuntimeControl, home: string): RuntimeControl {
  const storage = fileStorage(join(home, "changes-review.json"));
  return new Proxy(control, {
    get(target, key) {
      // Read now: before the runtime attaches, the stand-in has no library.
      const { library } = target;
      const remove = library?.remove;
      if (key !== "library" || library === undefined || remove === undefined)
        return Reflect.get(target, key);
      return {
        ...library,
        async remove(session: Parameters<typeof remove>[0]) {
          const result = await remove(session);
          const text = result.ok ? storage.read() : undefined;
          if (text !== undefined) {
            try {
              const marks = JSON.parse(text) as Record<string, unknown>;
              const { [session.id]: dropped, ...rest } = marks;
              if (dropped !== undefined) storage.write(JSON.stringify(rest));
            } catch {
              storage.setAside?.();
            }
          }
          return result;
        },
      };
    },
  });
}

export function createReview(deps: {
  readonly client: ClientStore;
  readonly actions: ActionRegistry;
  readonly config: Pick<Store<SypiConfig>, "get">;
  /** The directory the session edits files in. */
  readonly workspace: () => string;
  /** Where kept and reverted marks outlive the client; without it they last as long as it does. */
  readonly storage?: LedgerStorage;
}): Review {
  const { client, actions, config, workspace, storage } = deps;
  const state = createStore<ReviewState>(CLOSED);
  const patch = (change: Partial<ReviewState>): void => state.set((s) => ({ ...s, ...change }));
  const ui = (): ChangesReviewConfig => config.get().changesReview;
  /** The change a first press asked about, with the digest of the file the person was shown it for. */
  let asked: { readonly id: string; readonly digest: string } | undefined;
  const selected = (): Selection | undefined =>
    selectionOf(selectReview(client.get()), state.get());
  /** The selection when `allowed` says the action is on; else the notice says why not. */
  const guarded = (allowed: boolean, label: string): Selection | undefined => {
    if (!allowed) {
      patch({ notice: fill(ui().disabled, { action: label }) });
      return undefined;
    }
    return selected();
  };
  /** Every session's marks, as stored. A file that does not read as that is kept aside, not overwritten. */
  const stored = (): Record<string, ReviewState["decisions"]> => {
    const text = storage?.read();
    if (text === undefined) return {};
    try {
      return JSON.parse(text) as Record<string, ReviewState["decisions"]>;
    } catch {
      storage?.setAside?.();
      return {};
    }
  };
  /** A failed write costs the mark after a restart, never the action itself. */
  const save = (): void => {
    const sessionId = client.get().activeSessionId;
    if (storage === undefined || sessionId === undefined) return;
    try {
      const marks = Object.entries(state.get().decisions).filter(
        ([, decision]) => decision.kind !== "revert-failed",
      );
      storage.write(JSON.stringify({ ...stored(), [sessionId]: Object.fromEntries(marks) }));
    } catch (error) {
      patch({ notice: error instanceof Error ? error.message : String(error) });
    }
  };
  const decide = (id: string, decision: Decision | undefined): void => {
    state.set((s) => {
      const rest = Object.entries(s.decisions).filter(([key]) => key !== id);
      return {
        ...s,
        decisions: Object.fromEntries(decision === undefined ? rest : [...rest, [id, decision]]),
      };
    });
  };
  const go = (fileIndex: number, hunk: number): void => {
    asked = undefined;
    const file = selectReview(client.get())[fileIndex];
    if (file !== undefined) patch({ path: file.path, hunk, notice: "" });
  };
  return {
    state,
    open(path) {
      const files = selectReview(client.get());
      asked = undefined;
      const sessionId = client.get().activeSessionId;
      const decisions =
        storage === undefined || sessionId === undefined
          ? state.get().decisions
          : (stored()[sessionId] ?? {});
      state.set({ open: true, path: path ?? files[0]?.path, hunk: 0, decisions, notice: "" });
    },
    close() {
      asked = undefined;
      patch({ open: false, notice: "" });
    },
    select(path, hunk) {
      const now = state.get();
      // A card's buttons select their change before acting: reselecting the asked change keeps the question.
      if (now.path === path && now.hunk === hunk) return;
      asked = undefined;
      patch({ path, hunk, notice: "" });
    },
    moveFile(delta) {
      const files = selectReview(client.get());
      const at = selected();
      if (at === undefined) return;
      go((at.fileIndex + delta + files.length) % files.length, 0);
    },
    moveHunk(delta) {
      const files = selectReview(client.get());
      const at = selected();
      if (at === undefined) return;
      const next = at.hunkIndex + delta;
      if (next >= 0 && next < at.file.hunks.length) return go(at.fileIndex, next);
      const fileIndex = at.fileIndex + delta;
      if (fileIndex < 0 || fileIndex >= files.length) return;
      go(fileIndex, delta < 0 ? (files[fileIndex]?.hunks.length ?? 1) - 1 : 0);
    },
    keep() {
      asked = undefined;
      const at = guarded(ui().allowKeep, ui().keepLabel);
      if (at === undefined) return;
      if (state.get().decisions[at.hunk.id]?.kind === "reverted") return;
      const kept = state.get().decisions[at.hunk.id]?.kind === "kept";
      decide(at.hunk.id, kept ? undefined : { kind: "kept" });
      patch({ notice: "" });
      save();
    },
    revert() {
      const at = guarded(ui().allowRevert, ui().revertLabel);
      if (at === undefined) return;
      if (state.get().decisions[at.hunk.id]?.kind === "reverted") return;
      if (at.hunk.oldUnknown) return patch({ notice: ui().revertWholeFile });
      if (at.hunk.after === "") return patch({ notice: ui().revertNoPlace });
      const id = at.hunk.id;
      const before = asked;
      asked = undefined;
      try {
        const plan = planRevert(workspace(), at.file.path, at.hunk);
        if (before?.id !== id) {
          asked = { id, digest: plan.digest };
          return patch({
            notice: fill(ui().revertConfirm, { path: at.file.path, key: ui().keyRevert }),
          });
        }
        if (before.digest !== plan.digest)
          throw new Error(`${at.file.path}: ${ui().revertChanged}`);
        writeRevert(plan);
        decide(id, { kind: "reverted" });
        addNote(actions, diffTarget(at.file.path, at.hunk), ui().revertNote);
      } catch (error) {
        decide(id, {
          kind: "revert-failed",
          reason: error instanceof Error ? error.message : String(error),
        });
      }
      patch({ notice: "" });
      save();
    },
    copy(write) {
      asked = undefined;
      const at = guarded(ui().allowCopy, ui().copyLabel);
      if (at === undefined) return;
      // Anything but a sure copy is named by the toast every copy shows.
      write(diffText(at.hunk), ({ kind }) =>
        patch({ notice: kind === "copied" ? ui().copied : "" }),
      );
    },
    async openEditor() {
      asked = undefined;
      const at = guarded(ui().allowOpen, ui().openLabel);
      if (at === undefined) return;
      const line = ui().openAtLine && at.hunk.line !== undefined ? `:${String(at.hunk.line)}` : "";
      // The editor pane belongs to the panes package, which may be off.
      const result =
        actions.get(PANES_NVIM) === undefined
          ? ({ ok: false, reason: ui().noEditor } as const)
          : await actions.run(PANES_NVIM, `${at.file.path}${line}`);
      patch({ notice: result.ok ? fill(ui().opened, { path: at.file.path }) : result.reason });
    },
    async annotate() {
      asked = undefined;
      const at = guarded(
        ui().allowAnnotate && config.get().annotate.enabled && canAnnotate(actions),
        config.get().annotate.label,
      );
      if (at === undefined) return;
      const result = await annotate(actions, diffTarget(at.file.path, at.hunk));
      patch({ notice: result.ok ? "" : result.reason });
    },
    rework() {
      asked = undefined;
      const at = guarded(ui().allowRework, ui().reworkLabel);
      if (at === undefined) return;
      const line = at.hunk.line === undefined ? "" : ` at line ${String(at.hunk.line)}`;
      patch({ open: false, notice: "" });
      replaceDraft(
        client,
        actions,
        fill(ui().reworkPrompt, { path: at.file.path, line, hunk: diffText(at.hunk) }),
      );
    },
  };
}
