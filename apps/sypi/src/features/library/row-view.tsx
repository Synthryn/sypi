import { HALF_PAD_BOTTOM } from "../../ui/space.ts";
import { memo, type ReactElement } from "react";
import { Canvas, type CanvasShape } from "@synthryn/sytui";
import type { LibrarySession } from "../../runtime/control.ts";
import type { SessionForkLink } from "../../runtime/fork-control.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { useGraphics } from "../../shell/graphics.tsx";
import { Badge, Icon, ListRow } from "../../ui/index.ts";
import { formatRelativeAge } from "../../shell/session-sidebar.tsx";
import { linkLine } from "../fork/model.ts";
import type { Library } from "./types.ts";

const ASCII_ONLY = /^[\x20-\x7e]*$/u;

/** A rounded square 14 pixels wide, drawn in a 16-pixel (two columns, one row) canvas. */
const BOX = "M4 1 L12 1 Q15 1 15 4 L15 12 Q15 15 12 15 L4 15 Q1 15 1 12 L1 4 Q1 1 4 1 Z";
const TICK = "M4.5 8.2 L7 10.7 L11.5 5.5";

/** Pixels where the terminal draws them (box and dots mid-row); the glyph on cells and in ASCII. */
function Pixels({
  alt,
  shapes,
  glyph,
  rows,
}: {
  readonly alt: string;
  readonly shapes: readonly CanvasShape[];
  readonly glyph: string;
  /** Cell rows the row stands: the shapes sit mid-way down this canvas. */
  readonly rows: number;
}): ReactElement {
  const { config } = useEnvironment();
  const graphics = useGraphics() && !config.appearance.ascii;
  // Logical pixels are 16 per cell row and unscaled, so a taller canvas centres the glyph on the row.
  const drop = ((rows - 1) * 16) / 2;
  const placed = shapes.map((shape) => ({ ...shape, path: shift(shape.path, drop) }));
  return graphics ? (
    <Canvas alt={alt} width={2} height={rows} shapes={placed} cellFallback={<span>{glyph}</span>} />
  ) : (
    <span>{glyph}</span>
  );
}

/** An absolute-coordinate path moved down by `dy` (every pair is `x y`; commands are letters). */
function shift(path: CanvasShape["path"], dy: number): CanvasShape["path"] {
  if (dy === 0 || typeof path !== "string") return path;
  return path.replace(
    /(-?[\d.]+)\s+(-?[\d.]+)/gu,
    (_all, x: string, y: string) => `${x} ${Number(y) + dy}`,
  );
}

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
  hairline,
  current,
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
  /** A hairline splits the rows instead of a blank row. */
  readonly hairline: boolean;
  readonly current: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const messages = session.messages;
  const ui = config.library;
  const ascii = config.appearance.ascii;
  const badges = [
    current && ui.currentLabel !== "" ? (
      <Badge key="current" tone="accent">
        {ui.currentLabel}
      </Badge>
    ) : null,
    session.archived && ui.archived !== "" ? <Badge key="archived">{ui.archived}</Badge> : null,
    session.private && ui.privateMark !== "" ? (
      <Badge key="private" tone="warning">
        {ui.privateMark}
      </Badge>
    ) : null,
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
  const lines = meta !== "" && roomy ? 2 : 1;
  return (
    <div className={`${HALF_PAD_BOTTOM} ${position === 0 ? "" : "border-t border-hair"}`}>
      <ListRow
        testId={`library-row-${position}`}
        selected={selected}
        leading={
          <Pixels
            rows={lines}
            alt={marked === true ? ui.marked : ui.unmarked}
            glyph={
              marked === true
                ? ascii
                  ? ui.markedAscii
                  : ui.marked
                : ascii
                  ? ui.unmarkedAscii
                  : ui.unmarked
            }
            shapes={
              marked === true
                ? [
                    { path: BOX, fill: theme.colors.accent },
                    {
                      path: TICK,
                      stroke: theme.colors.onAccent,
                      strokeWidth: 1.6,
                      cap: "round",
                      join: "round",
                    },
                  ]
                : [{ path: BOX, stroke: theme.colors.subtle, strokeWidth: 1.3 }]
            }
          />
        }
        centred
        dense
        tight={hairline}
        title={`${indent}${depth > 0 ? branchGlyph : ""}${session.title ?? ui.untitled}`}
        {...(meta !== "" && roomy ? { subtitle: meta } : {})}
        marks={
          <>
            {session.pinned && ui.pinned !== "" ? <Icon name="pin" /> : null}
            {badges}
          </>
        }
        accessory={
          <Pixels
            rows={lines}
            alt="more"
            glyph={theme.icons.more}
            shapes={[3.5, 8, 12.5].map((x) => ({
              path: `M${x - 0.1} 8 L${x + 0.1} 8`,
              stroke: theme.colors.subtle,
              strokeWidth: 2,
              cap: "round",
            }))}
          />
        }
        onPress={() => {
          library.select(session.id);
          refocus();
        }}
      />
    </div>
  );
});

export function GroupHeader({ text }: { readonly text: string | undefined }): ReactElement | null {
  const { theme } = useEnvironment();
  return text === undefined ? null : (
    <div className="px-col-2 py-0 text-muted">
      <span className={`block ${theme.typography.strong}`}>{text}</span>
    </div>
  );
}
