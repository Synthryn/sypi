import { sessionTitleKey } from "../../../../../packages/protocol/src/session-catalog.ts";
import type { LibraryConfig } from "../../config/domains/library.ts";
import type { LibraryControl, LibrarySession } from "../../runtime/control.ts";
import type { Store } from "../../state/create-store.ts";
import { parseFilter, remoteKey } from "./filter.ts";
import { arrange, type Arranged } from "./order.ts";
import type { LibraryState } from "./types.ts";
import { groupOfFolder, type WorktreeGroup } from "./worktree.ts";

/** The listed sessions: filtered, ordered, nested under their forks and grouped by worktree when asked. */
export function createVisible(
  state: Store<LibraryState>,
  deps: {
    readonly control: () => LibraryControl | undefined;
    readonly config: () => LibraryConfig;
    readonly nest: () => boolean;
  },
) {
  const titleOf = (session: LibrarySession): string => session.title ?? deps.config().untitled;
  // One sort per change of the inputs: moving the selection reuses it.
  let cache: ({ key: readonly unknown[] } & Arranged) | undefined;
  const inScope = (session: LibrarySession, s: LibraryState = state.get()): boolean => {
    const own = deps.control()?.profileId?.();
    return (
      s.scope === "all" ||
      own === undefined ||
      session.profileId === null ||
      session.profileId === own
    );
  };
  const visible = (s: LibraryState = state.get()): readonly LibrarySession[] => {
    const key = [
      s.sessions,
      s.query,
      s.order,
      s.view,
      s.scope,
      deps.control()?.profileId?.(),
      deps.config().untitled,
      s.matching,
      s.matchingFor,
      deps.config().filterProfile,
      deps.config().filterState,
      deps.config().filterPinned,
      s.forks,
      deps.nest(),
      deps.config().groupByRepository,
      deps.config().unrecordedGroup,
    ];
    if (cache !== undefined && key.every((part, at) => part === cache?.key[at])) return cache.rows;
    const filter = parseFilter(s.query, deps.config());
    const remote = remoteKey(filter);
    const query = sessionTitleKey(filter.text);
    const shown = s.sessions.filter(
      (session) =>
        (s.view === "all" || session.archived === (s.view === "archived")) &&
        inScope(session, s) &&
        (!filter.pinned || session.pinned) &&
        (remote === undefined || (s.matchingFor === remote && s.matching?.has(session.id))) &&
        (query === "" ||
          sessionTitleKey(titleOf(session)).includes(query) ||
          session.id.includes(query)),
    );
    const unrecorded = deps.config().unrecordedGroup;
    const grouping = deps.config().groupByRepository
      ? (session: LibrarySession): WorktreeGroup =>
          groupOfFolder(session.workspace) ?? {
            repository: "",
            worktree: "",
            label: unrecorded,
          }
      : undefined;
    cache = {
      key,
      ...arrange(shown, s.order, titleOf, deps.nest() ? s.forks : undefined, grouping),
    };
    return cache.rows;
  };
  return {
    visible,
    inScope,
    depthOf: (id: string): number => cache?.depth.get(id) ?? 0,
    headerOf: (id: string): string | undefined => cache?.headers.get(id),
  };
}
