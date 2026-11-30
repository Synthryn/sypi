import type { ActionRegistry } from "../../actions/registry.ts";
import type { ChangesReviewConfig } from "../../config/domains/changes-review.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { replaceDraft } from "../context-menu/draft.ts";
import { PANES_NVIM } from "../panes/model.ts";
import { providerOf } from "../../runtime/roles.ts";
import { commandActionId } from "../plugin-views/commands.ts";
import { fill } from "../session-commands/model.ts";
import { selectReview, type ReviewFile, type ReviewHunk } from "./model.ts";

/** The role whose provider writes a revert once the person approves it. */
export const REVERT_ROLE = "hunk-revert";

export type Decision =
  | { readonly kind: "kept" }
  | { readonly kind: "revert-sent" }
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

export const diffText = (hunk: ReviewHunk): string => [hunk.header, ...hunk.lines].join("\n");

/** The revert command's argument: the file and the text it holds now (`now`) and should hold (`was`). */
export const revertArgument = (path: string, hunk: ReviewHunk): string =>
  JSON.stringify({ path, now: hunk.after, was: hunk.before });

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
  revert(): Promise<void>;
  copy(write: (text: string) => void): void;
  openEditor(): Promise<void>;
  rework(): void;
  /** A revert the runtime or the package refused. */
  revertFailed(reason: string): void;
  /** The oldest revert handed over was written. */
  revertDone(): void;
}

export function createReview(deps: {
  readonly client: ClientStore;
  readonly actions: ActionRegistry;
  readonly config: Pick<Store<SypiConfig>, "get">;
}): Review {
  const { client, actions, config } = deps;
  const state = createStore<ReviewState>(CLOSED);
  const patch = (change: Partial<ReviewState>): void => state.set((s) => ({ ...s, ...change }));
  const ui = (): ChangesReviewConfig => config.get().changesReview;
  /** Reverts handed over and not yet answered, oldest first: the package answers in the order it was asked. */
  const sent: { readonly id: string; readonly path: string }[] = [];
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
  const decide = (id: string, decision: Decision | undefined): void =>
    state.set((s) => {
      const rest = Object.entries(s.decisions).filter(([key]) => key !== id);
      return {
        ...s,
        decisions: Object.fromEntries(decision === undefined ? rest : [...rest, [id, decision]]),
      };
    });
  /** The package names the file in its refusals; the runtime's own refusals do not, and take the oldest. */
  const revertFailed = (reason: string): void => {
    const named = sent.findIndex((entry) => reason.includes(entry.path));
    const [entry] = sent.splice(Math.max(0, named), 1);
    if (entry !== undefined) decide(entry.id, { kind: "revert-failed", reason });
  };
  const revertDone = (): void => {
    const [entry] = sent.splice(0, 1);
    if (entry !== undefined) decide(entry.id, { kind: "reverted" });
  };
  const go = (fileIndex: number, hunk: number): void => {
    const file = selectReview(client.get())[fileIndex];
    if (file !== undefined) patch({ path: file.path, hunk, notice: "" });
  };
  return {
    state,
    open(path) {
      const files = selectReview(client.get());
      state.set({ ...state.get(), open: true, path: path ?? files[0]?.path, hunk: 0, notice: "" });
    },
    close: () => patch({ open: false, notice: "" }),
    select: (path, hunk) => patch({ path, hunk, notice: "" }),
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
      const at = guarded(ui().allowKeep, ui().keepLabel);
      if (at === undefined) return;
      const kept = state.get().decisions[at.hunk.id]?.kind === "kept";
      decide(at.hunk.id, kept ? undefined : { kind: "kept" });
      patch({ notice: "" });
    },
    async revert() {
      const at = guarded(ui().allowRevert, ui().revertLabel);
      if (at === undefined) return;
      const provider = providerOf(REVERT_ROLE);
      const id = provider && commandActionId(provider.package, provider.command);
      if (id === undefined || actions.get(id) === undefined)
        return patch({ notice: ui().revertUnavailable });
      if (at.hunk.oldUnknown) return patch({ notice: ui().revertWholeFile });
      if (at.hunk.after === "") return patch({ notice: ui().revertNoPlace });
      decide(at.hunk.id, { kind: "revert-sent" });
      sent.push({ id: at.hunk.id, path: at.file.path });
      patch({ notice: fill(ui().revertAsk, { path: at.file.path }) });
      const result = await actions.run(id, revertArgument(at.file.path, at.hunk));
      if (!result.ok) revertFailed(result.reason);
    },
    copy(write) {
      const at = guarded(ui().allowCopy, ui().copyLabel);
      if (at === undefined) return;
      write(diffText(at.hunk));
      patch({ notice: ui().copied });
    },
    async openEditor() {
      const at = guarded(ui().allowOpen, ui().openLabel);
      if (at === undefined) return;
      const line = ui().openAtLine && at.hunk.line !== undefined ? `:${String(at.hunk.line)}` : "";
      const result = await actions.run(PANES_NVIM, `${at.file.path}${line}`);
      patch({ notice: result.ok ? fill(ui().opened, { path: at.file.path }) : result.reason });
    },
    rework() {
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
    revertFailed,
    revertDone,
  };
}
