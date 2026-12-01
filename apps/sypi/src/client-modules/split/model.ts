import type { ActionResult } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { recordedEvents } from "../../runtime/recorded.ts";
import type { LibrarySession, RuntimeControl } from "../../runtime/control.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { resumeSession } from "../../features/library/index.tsx";
import { showToast } from "../../features/toasts/hub.ts";
import { fill } from "../../text/template.ts";

/** The second pane: which stored or live session it shows, and how much room it takes. */
export interface SplitState {
  readonly open: boolean;
  /** The client session the pane draws (a saved session loads under its own view id). */
  readonly viewId: string | undefined;
  /** The runtime's session the pane stands for, for `Continue here`. */
  readonly sessionId: string | undefined;
  readonly title: string;
  /** Loaded from storage rather than live in this client. */
  readonly saved: boolean;
  /** Percent of the conversation area; `undefined` follows the `split.share` setting. */
  readonly share: number | undefined;
  /** The session chooser is open. */
  readonly picking: boolean;
}

const CLOSED: SplitState = {
  open: false,
  viewId: undefined,
  sessionId: undefined,
  title: "",
  saved: false,
  share: undefined,
  picking: false,
};

/** A saved session shown in the pane is a client session of its own: `split:<session>`. */
const splitViewId = (sessionId: string): string => `split:${sessionId}`;

/** The share the pane has now, held between the settings' bounds. */
export function shareOf(state: SplitState, split: SypiConfig["split"]): number {
  return Math.min(split.maxShare, Math.max(split.minShare, state.share ?? split.share));
}

/** Columns of the pane (its divider included) out of `available` columns, never less than 1 nor all of them. */
export function paneColumns(available: number, share: number): number {
  return Math.min(Math.max(1, available - 1), Math.max(1, Math.round((available * share) / 100)));
}

export interface Split {
  readonly state: Store<SplitState>;
  /** Show session `id` beside the conversation, loading it when the client does not hold it. */
  show(id: string, title?: string): Promise<ActionResult>;
  close(): void;
  /** Open the pane (the chooser when no session was chosen yet) or close it. */
  toggle(): void;
  choose(): void;
  stopChoosing(): void;
  /** Move the divider by `percent` (positive gives the pane more room). */
  resize(percent: number): void;
  setShare(percent: number): void;
  /** Make the pane's session the one the composer continues; the pane shows the one it replaces. */
  swap(): Promise<ActionResult>;
  /** The sessions the runtime keeps; empty, with a toast saying why, when it cannot list them. */
  saved(): Promise<readonly LibrarySession[]>;
}

export interface SplitDeps {
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly config: Store<SypiConfig>;
  readonly control: RuntimeControl;
}

export function createSplit(deps: SplitDeps): Split {
  const { client, app, config, control } = deps;
  const state = createStore<SplitState>(CLOSED);
  const patch = (change: Partial<SplitState>): void =>
    state.set((current) => ({ ...current, ...change }));
  const fail = (template: string, reason: string): ActionResult => {
    showToast(app, { tone: "danger", text: fill(template, { reason }) });
    return { ok: false, reason };
  };
  const clamp = (percent: number): number => {
    const { minShare, maxShare } = config.get().split;
    return Math.min(maxShare, Math.max(minShare, Math.round(percent)));
  };

  async function show(id: string, title?: string): Promise<ActionResult> {
    const known = client.get().entities.sessions[id];
    const name = title ?? (known?.title === undefined || known.title === "" ? id : known.title);
    if ((known?.messageIds.length ?? 0) > 0) {
      patch({ open: true, viewId: id, sessionId: id, title: name, saved: false, picking: false });
      return { ok: true };
    }
    const viewId = splitViewId(id);
    if ((client.get().entities.sessions[viewId]?.messageIds.length ?? 0) === 0) {
      const stored = await control.library?.recorded?.messages(id);
      if (stored === undefined) {
        return fail(config.get().split.loadFailed, "this runtime cannot read saved sessions");
      }
      if (!stored.ok) return fail(config.get().split.loadFailed, stored.reason);
      client.push(...recordedEvents(viewId, name, stored.messages));
      client.flush();
    }
    patch({ open: true, viewId, sessionId: id, title: name, saved: true, picking: false });
    return { ok: true };
  }

  return {
    state,
    show,
    close: () => patch({ open: false, picking: false }),
    toggle() {
      const current = state.get();
      if (current.open) patch({ open: false, picking: false });
      else if (current.viewId !== undefined) patch({ open: true });
      else patch({ picking: true });
    },
    choose: () => patch({ picking: true }),
    stopChoosing: () => patch({ picking: false }),
    resize(percent) {
      const next = clamp(shareOf(state.get(), config.get().split) + percent);
      patch({ share: next });
    },
    setShare: (percent) => patch({ share: clamp(percent) }),
    async saved() {
      try {
        return (await control.library?.list()) ?? [];
      } catch (error) {
        fail(config.get().split.listFailed, error instanceof Error ? error.message : String(error));
        return [];
      }
    },
    async swap() {
      const { sessionId, title } = state.get();
      const active = client.get().activeSessionId;
      if (sessionId === undefined) return { ok: false, reason: "no session is open in the pane" };
      const target: Pick<LibrarySession, "id" | "title"> = { id: sessionId, title };
      const result = await resumeSession(control, client, target);
      if (!result.ok) return fail(config.get().split.swapFailed, result.reason);
      if (active === undefined) patch({ open: false });
      else await show(active);
      return { ok: true };
    },
  };
}

export interface ChooserItem {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly keywords: string;
}

/**
 * The sessions the chooser offers: the ones this client holds (live), then the saved ones the
 * runtime lists that it does not hold. The session the composer continues is left out.
 */
export function chooserItems(
  client: ClientStore,
  saved: readonly Pick<LibrarySession, "id" | "title" | "archived">[],
  words: Pick<SypiConfig["split"], "liveChip" | "savedChip" | "listLimit">,
): ChooserItem[] {
  const { entities, activeSessionId } = client.get();
  const live = Object.values(entities.sessions)
    .filter(
      (session) =>
        session.id !== activeSessionId &&
        !session.id.startsWith("split:") &&
        !session.id.includes("#") &&
        session.messageIds.length > 0,
    )
    .map((session) => ({
      id: session.id,
      label: session.title === "" ? session.id : session.title,
      description: words.liveChip,
      keywords: session.id,
    }));
  const held = new Set([...live.map((item) => item.id), activeSessionId]);
  const stored = saved
    .filter((session) => !held.has(session.id) && !session.archived)
    .slice(0, words.listLimit)
    .map((session) => ({
      id: session.id,
      label: session.title === null || session.title === "" ? session.id : session.title,
      description: words.savedChip,
      keywords: session.id,
    }));
  return [...live, ...stored];
}
