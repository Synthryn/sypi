import { memo, type ReactElement } from "react";
import type { LibrarySession } from "../../runtime/control.ts";
import type { SessionForkLink } from "../../runtime/fork-control.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { Badge, Icon, ListRow } from "../../ui/index.ts";
import { formatRelativeAge } from "../../shell/session-sidebar.tsx";
import { linkLine } from "../fork/model.ts";
import { useMessageCount } from "./counts.ts";
import type { Library } from "./types.ts";

const ASCII_ONLY = /^[\x20-\x7e]*$/u;

/** Memoized: a step of the selection redraws the two rows it touches, not the whole window. */
export const LibraryRow = memo(function LibraryRow({
  position,
  library,
  session,
  selected,
  marked,
  link,
  depth,
  refocus,
  roomy,
  current,
  messages: loaded,
}: {
  readonly library: Library;
  readonly session: LibrarySession;
  readonly selected: boolean;
  /** Set while sessions are marked: whether this one is. */
  readonly marked: boolean | undefined;
  /** The row's place in the list: the stable part of its test id (titles repeat, session ids differ per home). */
  readonly position: number;
  /** Where the session was forked from, when forks are nested. */
  readonly link: SessionForkLink | undefined;
  /** How many listed ancestors the session has. */
  readonly depth: number;
  /** Gives the page's key field the focus back after a tap. */
  readonly refocus: () => void;
  /** The row is tall enough to carry where a fork came from under its title. */
  readonly roomy: boolean;
  /** The session is the one open now. */
  readonly current: boolean;
  /** How many messages the session holds, when the client has loaded it. */
  readonly messages: number | undefined;
}): ReactElement {
  const { config } = useEnvironment();
  const messages = useMessageCount(library, session.id, loaded);
  const ui = config.library;
  const ascii = config.appearance.ascii;
  const badges = [
    current && ui.currentLabel !== "" ? (
      <Badge key="current" tone="accent">
        {ui.currentLabel}
      </Badge>
    ) : null,
    session.archived && ui.archived !== "" ? <Badge key="archived">{ui.archived}</Badge> : null,
    session.profileDeleted && ui.profileDeletedMark !== "" ? (
      <Badge key="deleted" tone="warning">
        {ui.profileDeletedMark}
      </Badge>
    ) : null,
  ];
  const indentUnit =
    ascii && !ASCII_ONLY.test(config.fork.treeIndent) ? "  " : config.fork.treeIndent;
  const branchGlyph =
    ascii && !ASCII_ONLY.test(config.fork.treeBranch) ? "+- " : config.fork.treeBranch;
  const indent = indentUnit.repeat(Math.max(0, depth - 1));
  const forked = link === undefined ? "" : linkLine(link, config);
  const states = {
    pending: ui.statePending,
    "outcome-unknown": ui.stateUnknown,
    completed: ui.stateCompleted,
    terminal: ui.stateTerminal,
  };
  const meta = [
    messages === undefined ? "" : fill(ui.messagesMeta, { count: messages }),
    formatRelativeAge(session.updatedAt, Date.now()),
    session.recovery === undefined ? "" : states[session.recovery],
    forked,
  ]
    .filter((part) => part !== "")
    .join(ui.metaSeparator);
  return (
    <div className={position === 0 ? "" : "pt-row-1"}>
      <ListRow
        testId={`library-row-${position}`}
        selected={selected}
        leading={
          <span>
            {marked === true
              ? ascii
                ? ui.markedAscii
                : ui.marked
              : ascii
                ? ui.unmarkedAscii
                : ui.unmarked}
          </span>
        }
        dense
        title={`${indent}${depth > 0 ? branchGlyph : ""}${session.title ?? ui.untitled}`}
        {...(meta !== "" && roomy ? { subtitle: meta } : {})}
        marks={
          <>
            {session.pinned && ui.pinned !== "" ? <Icon name="pin" /> : null}
            {badges}
          </>
        }
        accessory={<Icon name="more" />}
        onPress={() => {
          library.select(session.id);
          refocus();
        }}
      />
    </div>
  );
});
