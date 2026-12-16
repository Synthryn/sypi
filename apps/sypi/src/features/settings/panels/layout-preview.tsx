import type { ReactElement, ReactNode } from "react";
import { useRenderContext } from "sytui";
import { regionsFor } from "../../../shell/regions.ts";
import { fill } from "../../../text/template.ts";
import { useEnvironment } from "../../../theme/context.tsx";
import { Capped, LESS_ONE_CELL, Rounded } from "../../../ui/rounded.tsx";
import { gap, px } from "../../../ui/space.ts";

const FILL = "bg-overlay";

/** One region of the map on one row: its name, cut when the column is narrow. */
function Region({ text }: { readonly text: string }): ReactElement {
  return (
    <Capped
      fill={FILL}
      radius="rounded-chip"
      pad="px-chip-x"
      capPad={LESS_ONE_CELL["px-chip-x"] ?? "px-0"}
      className="flex flex-row min-w-0 text-ink"
    >
      <span className="min-w-0 truncate">{text}</span>
    </Capped>
  );
}

/** A sidebar beside the conversation, as tall as it, taking its share of the width. */
function Side({
  share,
  children,
}: {
  readonly share: number;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <Rounded
      fill={FILL}
      radius="rounded-card"
      pad={px(1)}
      cellPad="px-0"
      frame="min-w-0"
      style={{ flexBasis: 0, flexGrow: share }}
      className="flex flex-col min-w-0 text-ink"
    >
      {children}
    </Rounded>
  );
}

/**
 * Settings > Layout's preview: the regions the Full interface draws at this terminal's size under the
 * staged layout settings, by the shell's own rules (`regionsFor`), with the sidebars at their share
 * of the width. A threshold that hides a region says so under the map.
 */
export function LayoutMap(): ReactElement {
  const { config } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  const layout = config.layout;
  const t = config.editors;
  // The map shows the right panel as it would sit when opened, so its width setting stays visible.
  const show = regionsFor(layout, columns, rows, false, { right: true });
  const left = show.left ? layout.leftSidebarWidth : 0;
  const right = show.right ? layout.rightSidebarWidth : 0;
  const todos = !show.dock
    ? undefined
    : show.todosInSidebar
      ? "side"
      : columns < layout.todoSummaryBelowColumns
        ? t.layoutTodoSummary
        : fill(t.layoutTodos, { rows: layout.todoMaxRows });
  const notes = [
    show.left ? "" : fill(t.layoutLeftHidden, { columns: layout.leftSidebarMinColumns }),
    show.right ? "" : fill(t.layoutRightHidden, { columns: layout.rightSidebarMinColumns }),
    show.dock ? "" : fill(t.layoutCondensed, { rows: layout.condenseRows }),
  ].filter((note) => note !== "");
  return (
    <div className={`flex flex-col ${gap(1)} ${px(1)}`}>
      <span className="text-subtle break-words">{fill(t.layoutAt, { columns, rows })}</span>
      <Region
        text={columns < layout.compactHeaderColumns ? t.layoutHeaderCompact : t.layoutHeader}
      />
      <div className={`flex flex-row ${gap(1)}`}>
        {show.left && (
          <Side share={left}>
            <span className="truncate">{t.layoutSidebar}</span>
            <span className="truncate">{fill(t.layoutWidth, { columns: left })}</span>
          </Side>
        )}
        <div
          className="flex flex-col min-w-0"
          style={{ flexBasis: 0, flexGrow: Math.max(1, columns - left - right) }}
        >
          <Region text={fill(t.layoutTranscript, { rows: layout.minTranscriptRows })} />
          {todos !== undefined && todos !== "side" && <Region text={todos} />}
          <Region
            text={fill(t.layoutApproval, { min: layout.dockMinRows, max: layout.dockMaxRows })}
          />
          <Region text={t.layoutComposer} />
        </div>
        {show.right && (
          <Side share={right}>
            <span className="truncate">{t.layoutSidebar}</span>
            <span className="truncate">{fill(t.layoutWidth, { columns: right })}</span>
            {todos === "side" && (
              <span className="truncate">{fill(t.layoutTodos, { rows: layout.todoMaxRows })}</span>
            )}
          </Side>
        )}
      </div>
      {notes.map((note) => (
        <span key={note} className="text-subtle break-words">
          {note}
        </span>
      ))}
    </div>
  );
}
