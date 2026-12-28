import type { ActionRegistry } from "../../actions/registry.ts";
import type { FindConfig } from "../../config/domains/find.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectSessionUi } from "../../state/selectors.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { JUMP_ACTION } from "../transcript/transcript.tsx";
import { OLDER_ACTION, REVEAL_ACTION } from "../transcript/index.ts";
import { createCorpus } from "./corpus.ts";
import { clearMarks, findMarks } from "./marks.ts";
import { createSearcher, locate, type Result } from "./searcher.ts";
import type { Query } from "./search.ts";
import type { View } from "../transcript/visible.ts";

type Status = "idle" | "none" | "invalid" | "slow" | "found";

export interface FindState {
  readonly open: boolean;
  readonly query: Query;
  readonly status: Status;
  readonly total: number;
  readonly capped: boolean;
  /** Zero-based position of the current match; -1 without one. */
  readonly at: number;
  /** Bumped by every request to open, so a bar that is already open takes the focus again. */
  readonly focus: number;
}

export type Toggle = "caseSensitive" | "regex" | "wholeWord";

export interface Finder {
  readonly state: Store<FindState>;
  open(): void;
  /** `restore` puts the conversation back where it was when the bar opened. */
  close(restore: boolean): void;
  setText(text: string): void;
  toggle(which: Toggle): void;
  /** The next (1) or previous (-1) match; at an end it loads older history, then wraps. */
  step(direction: -1 | 1): Promise<void>;
  dispose(): void;
  /** How replies are read now: their text is searched as it looks on screen. */
  setView(view: View | undefined): void;
  /** Searches again after a setting changed. */
  update(): void;
}

const query = (words: FindConfig): Query => ({
  text: "",
  caseSensitive: words.caseSensitive,
  regex: words.regex,
  wholeWord: words.wholeWord,
});

/**
 * The find bar's engine. It searches the active session's loaded messages and tool call text,
 * counts matches incrementally as the query or the transcript changes, and moves the transcript to
 * the match being shown. Nothing here runs while the bar is closed.
 */
export function createFinder(deps: {
  readonly client: ClientStore;
  readonly actions: ActionRegistry;
  readonly config: () => FindConfig;
  /** Whether a tool's cards start collapsed to their header line. */
  readonly collapsedByDefault: (toolName: string) => boolean;
}): Finder {
  const { client, actions } = deps;
  const corpus = createCorpus();
  const searcher = createSearcher();
  const state = createStore<FindState>({
    open: false,
    query: query(deps.config()),
    status: "idle",
    total: 0,
    capped: false,
    at: -1,
    focus: 0,
  });
  let result: Result | undefined;
  let view: View | undefined;
  /** Where the conversation was when the bar opened: a message to scroll back to, or the live end. */
  let origin: { readonly messageId: string | undefined } | undefined;
  let busy = false;
  let stopClient: (() => void) | undefined;
  let seen = { entities: client.get().entities, session: client.get().activeSessionId };

  const sessionUi = () => selectSessionUi(client.get(), client.get().activeSessionId ?? "");

  /** The match to start on: the first at or after the top of the view, else the newest. */
  function start(found: Result): number {
    const anchor = sessionUi().scrollAnchor?.messageId;
    if (anchor === undefined) return found.total - 1;
    const order = client.get().entities.sessions[client.get().activeSessionId ?? ""]?.messageIds;
    const from = order?.indexOf(anchor) ?? -1;
    const hit = found.hits.find((entry) => entry.segment.order >= from);
    return hit === undefined ? found.total - 1 : hit.first;
  }

  function publish(at: number): void {
    const found = result;
    if (found === undefined) return;
    const current = state.get();
    const place = locate(found.hits, at);
    findMarks.set({
      matcher: found.matcher,
      current: place && { segment: place.hit.segment.id, nth: place.nth },
      view,
    });
    state.set({
      ...current,
      status: "found",
      total: found.total,
      capped: found.capped,
      at,
    });
  }

  /** Searches again; `at` is the match to land on, or the position kept (clamped) when omitted. */
  function refresh(at?: number): void {
    const current = state.get();
    const words = deps.config();
    if (current.query.text.length < words.minChars) {
      result = undefined;
      clearMarks();
      state.set({ ...current, status: "idle", total: 0, capped: false, at: -1 });
      return;
    }
    const segments = corpus.segments(client.get(), words.includeTools, view);
    const ran = searcher.run(segments, current.query, words.maxMatches);
    result = ran === "slow" ? undefined : ran;
    if (result === undefined) {
      clearMarks();
      const status = ran === "slow" ? "slow" : "invalid";
      state.set({ ...current, status, total: 0, capped: false, at: -1 });
      return;
    }
    if (result.total === 0) {
      clearMarks();
      state.set({ ...current, status: "none", total: 0, capped: false, at: -1 });
      return;
    }
    publish(Math.min(at ?? (current.at < 0 ? start(result) : current.at), result.total - 1));
  }

  /** Moves the transcript to the `at`-th match. */
  function show(at: number): void {
    publish(at);
    const place = result && locate(result.hits, at);
    if (place === undefined) return;
    const { segment } = place.hit;
    if (segment.toolCallId !== undefined && deps.config().expandTools) {
      const id = client.get().activeSessionId;
      const call = client.get().entities.toolCalls[segment.toolCallId];
      if (id !== undefined && call !== undefined) {
        // A card is open when its default (collapsed or not) is flipped by the person's toggle.
        const toggled = segment.toolCallId in selectSessionUi(client.get(), id).expanded;
        if (deps.collapsedByDefault(call.name) !== toggled) client.toggleExpanded(id, call.id);
      }
    }
    void actions.run(REVEAL_ACTION, segment.messageId);
  }

  /** Loads older history page by page until a match appears before `pivot`; false when none did. */
  async function earlier(pivot: string | undefined): Promise<boolean> {
    for (let page = 0; page < deps.config().olderPages; page++) {
      const id = client.get().activeSessionId;
      // A full window drops a newer page for each older one, so its length cannot tell progress.
      const before = client.get().entities.sessions[id ?? ""]?.messageIds[0];
      await actions.run(OLDER_ACTION);
      const after = client.get().entities.sessions[id ?? ""]?.messageIds[0];
      if (after === before) return false;
      refresh();
      const hit = result?.hits.find((entry) => entry.segment.id === pivot);
      if (pivot === undefined && result !== undefined && result.total > 0) {
        show(result.total - 1);
        return true;
      }
      if (hit !== undefined && hit.first > 0) {
        show(hit.first - 1);
        return true;
      }
    }
    return false;
  }

  const onClient = (): void => {
    const { entities, activeSessionId } = client.get();
    if (entities === seen.entities && activeSessionId === seen.session) return;
    // An expression too slow once is too slow for every delta of the same conversation.
    const stale = state.get().status === "slow" && activeSessionId === seen.session;
    seen = { entities, session: activeSessionId };
    if (!busy && state.get().open && !stale) refresh();
  };

  return {
    state,
    open() {
      const current = state.get();
      if (current.open) {
        state.set({ ...current, focus: current.focus + 1 });
        return;
      }
      origin = { messageId: sessionUi().scrollAnchor?.messageId };
      seen = { entities: client.get().entities, session: client.get().activeSessionId };
      stopClient = client.subscribe(onClient);
      state.set({
        ...current,
        // The field cannot select its text, so a fresh search must not inherit the last one.
        query: query(deps.config()),
        open: true,
        focus: current.focus + 1,
      });
      refresh();
    },
    close(restore) {
      if (!state.get().open) return;
      stopClient?.();
      stopClient = undefined;
      clearMarks();
      searcher.reset();
      corpus.clear();
      result = undefined;
      state.set({ ...state.get(), open: false, status: "idle", total: 0, capped: false, at: -1 });
      if (restore && origin !== undefined) {
        if (origin.messageId === undefined) void actions.run(JUMP_ACTION);
        else void actions.run(REVEAL_ACTION, origin.messageId);
      }
      origin = undefined;
      // The field that held the focus is gone; typing goes on in the composer.
      if (actions.get("composer.focus") !== undefined) void actions.run("composer.focus");
    },
    setText(text) {
      state.set({ ...state.get(), query: { ...state.get().query, text }, at: -1 });
      refresh();
      if (result !== undefined && result.total > 0) show(state.get().at);
    },
    toggle(which) {
      const current = state.get();
      state.set({
        ...current,
        query: { ...current.query, [which]: !current.query[which] },
        at: -1,
      });
      refresh();
      if (result !== undefined && result.total > 0) show(state.get().at);
    },
    async step(direction) {
      if (busy) return;
      busy = true;
      try {
        const current = state.get();
        if (["idle", "invalid", "slow"].includes(current.status)) return;
        const found = result;
        if (found === undefined || found.total === 0) {
          // Nothing loaded matches: the answer may be in history that is not loaded yet.
          await earlier(undefined);
          return;
        }
        const next = current.at + direction;
        if (next >= 0 && next < found.total) {
          show(next);
        } else if (next < 0) {
          const pivot = found.hits[0]?.segment.id;
          if (pivot === undefined || !(await earlier(pivot))) show(found.total - 1);
        } else {
          show(0);
        }
      } finally {
        busy = false;
        onClient();
      }
    },
    setView(next) {
      if (next === view) return;
      view = next;
      if (state.get().open) refresh();
    },
    update() {
      if (state.get().open) refresh();
    },
    dispose() {
      stopClient?.();
      clearMarks();
    },
  };
}
