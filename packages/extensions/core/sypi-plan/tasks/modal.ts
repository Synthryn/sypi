import {
  type CancelClaim,
  type Component,
  type RenderContext,
  type TuiInputLayer,
  clampLines,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { ScrollFrame, type ScrollFrameState } from "@synthryn/sypi-coding-agent/extension-api";
import type { TaskDoc } from "./frontmatter.ts";
import {
  MODAL_VIEWPORT_FRACTION,
  priorityLabel,
  truncateTaskText,
  type Fg,
  type TaskModalAction,
  type TaskModalOptions,
} from "./surface-shared.ts";

function taskModalBodyViewport(): number {
  const rows =
    typeof process.stdout.rows === "number" && Number.isFinite(process.stdout.rows)
      ? Math.max(1, Math.floor(process.stdout.rows))
      : 40;
  return Math.max(6, Math.floor(rows * MODAL_VIEWPORT_FRACTION) - 11);
}

/** Centered ticket detail surface; actions return to the board's existing flows. */
export function createTaskModal(
  doc: TaskDoc,
  blocking: readonly string[],
  done: (action: TaskModalAction | undefined) => void,
  fg: Fg,
  options: TaskModalOptions = {},
): Component {
  let closed = false;
  const requestRender = options.requestRender ?? (() => undefined);
  const finish = (action: TaskModalAction | undefined): void => {
    if (action === undefined) {
      if (closed) return;
      closed = true;
    }
    done(action);
  };
  const actions = [
    { kind: "edit", label: "e edit" },
    { kind: "move", label: "m move" },
    { kind: "assign", label: "a assign" },
  ] as const;
  const bodyLines = doc.body.trim() === "" ? ["(no description)"] : doc.body.split("\n");
  const body: Component = {
    getContentRows: (): number => bodyLines.length,
    render: (width): string[] =>
      clampLines(
        bodyLines.map((raw) =>
          raw.trim() === "" ? "" : fg("text", truncateTaskText(raw, width, "…")),
        ),
        width,
      ),
    invalidate: (): void => undefined,
  };
  const scrollHint = (state: ScrollFrameState): string => {
    const remaining = Math.max(0, state.contentRows - state.offset - state.viewportRows);
    const hints = [
      state.canScrollUp ? `↑ ${state.offset} more lines` : "",
      state.canScrollDown ? `↓ ${remaining} more lines` : "",
    ].filter((hint) => hint !== "");
    return fg("dim", hints.join(" · "));
  };
  const bodyScroll = new ScrollFrame({
    child: body,
    childOwnership: "borrowed",
    columns: 1,
    rows: 1,
    id: "task-modal-body",
    scrollbar: false,
    overflowHint: scrollHint,
  });
  const scrollBy = (delta: number): void => {
    const before = bodyScroll.scrollOffset;
    bodyScroll.scrollBy(delta);
    if (bodyScroll.scrollOffset !== before) requestRender();
  };
  const scrollKey = (data: string): boolean => {
    const before = bodyScroll.scrollOffset;
    const handled = bodyScroll.handleKey(data);
    if (bodyScroll.scrollOffset !== before) requestRender();
    return handled;
  };
  const renderBody = (
    width: number,
    viewportRows: number | undefined,
    context?: RenderContext,
  ): string[] => {
    const inner = Math.max(1, width);
    const meta = [
      `${doc.meta.status} · ${priorityLabel(doc.meta.priority)}`,
      doc.meta.assignee === null ? "unassigned" : `@${doc.meta.assignee}`,
      doc.meta.tags.length === 0 ? "no tags" : doc.meta.tags.map((tag) => `#${tag}`).join(" "),
    ];
    const lines: string[] = [];
    if (options.showIdentity !== false) lines.push(fg("accent", doc.meta.id));
    lines.push(
      fg("mdHeading", truncateTaskText(doc.meta.title, inner, "…")),
      "",
      fg("muted", truncateTaskText(meta.join("  ·  "), inner, "…")),
    );
    if (blocking.length > 0) {
      lines.push(fg("warning", truncateTaskText(`blocked by: ${blocking.join(", ")}`, inner, "…")));
    }
    lines.push("", fg("dim", "-".repeat(inner)), fg("muted", "description"));
    const maxBody =
      viewportRows === undefined
        ? taskModalBodyViewport()
        : Math.max(1, Math.floor(viewportRows) - lines.length - 3);
    const bodyStart = lines.length;
    const scrollRows =
      bodyLines.length > maxBody ? maxBody + 1 : Math.max(1, Math.min(bodyLines.length, maxBody));
    bodyScroll.setViewport(inner, scrollRows);
    const scrollContext =
      context === undefined
        ? undefined
        : ({
            publish: (region): void => {
              context.publish({
                ...region,
                id: region.id === "task-modal-body-viewport" ? "task-modal-body" : region.id,
                row: region.row + bodyStart,
                handlePointer: (intent): void => {
                  const before = bodyScroll.scrollOffset;
                  region.handlePointer(intent);
                  if (bodyScroll.scrollOffset !== before) requestRender();
                },
              });
            },
            offset: (rows, columns = 0): RenderContext => context.offset(bodyStart + rows, columns),
          } satisfies RenderContext);
    lines.push(...bodyScroll.render(inner, scrollContext));
    lines.push("", fg("muted", truncateTaskText("e edit  m move  a assign", inner, "…")));
    const actionRow = lines.length - 1;
    let column = 0;
    for (const action of actions) {
      const labelWidth = visibleWidth(action.label);
      if (column < inner && labelWidth > 0) {
        context?.publish({
          id: `task-modal-${action.kind}`,
          column,
          row: actionRow,
          width: Math.min(labelWidth, inner - column),
          height: 1,
          clickOnly: true,
          handlePointer: (intent): void => {
            if (intent.kind === "activate") finish({ kind: action.kind });
          },
        });
      }
      column += labelWidth + 2;
    }
    return clampLines(lines, inner);
  };
  const render = (width: number, context?: RenderContext): string[] =>
    renderBody(width, undefined, context);
  const renderViewport = (width: number, rows: number, context?: RenderContext): string[] =>
    renderBody(width, Math.max(0, Math.floor(rows)), context).slice(
      0,
      Math.max(0, Math.floor(rows)),
    );
  const cancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: () => !closed,
    settle: () => finish(undefined),
  };
  const inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event): void => {
      if (event.type === "key") {
        if (event.data === "q" || event.data === "\x1b") finish(undefined);
        else if (event.data === "k") scrollBy(-1);
        else if (event.data === "j") scrollBy(1);
        else if (event.data === "\x1b[5~") scrollBy(-taskModalBodyViewport());
        else if (event.data === "\x1b[6~") scrollBy(taskModalBodyViewport());
        else if (scrollKey(event.data)) return;
        else if (event.data === "e" || event.data === "m" || event.data === "a") {
          finish({
            kind: event.data === "e" ? "edit" : event.data === "m" ? "move" : "assign",
          });
        }
      }
    },
  };
  const handleInput = (data: string): void => {
    inputLayer.handleInput({ type: "key", data });
  };
  return {
    inputLayer,
    cancelClaim,
    render,
    renderViewport,
    handleInput,
    invalidate(): void {
      bodyScroll.invalidate();
      requestRender();
    },
    dispose(): void {
      bodyScroll.dispose();
    },
  };
}
