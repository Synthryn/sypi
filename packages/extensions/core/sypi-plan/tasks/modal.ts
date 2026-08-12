import {
  type CancelClaim,
  type Component,
  type RenderContext,
  type TuiInputLayer,
  clampLines,
  visibleWidth,
} from "@synthryn/sypi-tui";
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
  let scrollOffset = 0;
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
  const scroll = (delta: number): void => {
    const maximum = Math.max(0, bodyLines.length - taskModalBodyViewport());
    const next = Math.max(0, Math.min(scrollOffset + delta, maximum));
    if (next === scrollOffset) return;
    scrollOffset = next;
    requestRender();
  };
  const render = (width: number, context?: RenderContext): string[] => {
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
    const maxBody = taskModalBodyViewport();
    const start = Math.max(0, Math.min(scrollOffset, Math.max(0, bodyLines.length - maxBody)));
    scrollOffset = start;
    const end = Math.min(bodyLines.length, start + maxBody);
    const scrollHint = [
      start > 0 ? `↑ ${start} more lines` : "",
      end < bodyLines.length ? `↓ ${bodyLines.length - end} more lines` : "",
    ]
      .filter((hint) => hint !== "")
      .join(" · ");
    lines.push(fg("dim", scrollHint));
    const bodyStart = lines.length;
    for (let index = start; index < end; index += 1) {
      const raw = bodyLines[index] ?? "";
      lines.push(raw.trim() === "" ? "" : fg("text", truncateTaskText(raw, inner, "…")));
    }
    context?.publish({
      id: "task-modal-body",
      column: 0,
      row: bodyStart,
      width: inner,
      height: Math.max(1, end - start),
      handlePointer: (intent): void => {
        if (intent.kind === "scroll") scroll(intent.delta);
      },
    });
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
          handlePointer: (intent): void => {
            if (intent.kind === "activate") finish({ kind: action.kind });
          },
        });
      }
      column += labelWidth + 2;
    }
    return clampLines(lines, inner);
  };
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
        else if (event.data === "\x1b[A" || event.data === "\x1b[OA" || event.data === "k")
          scroll(-1);
        else if (event.data === "\x1b[B" || event.data === "\x1b[OB" || event.data === "j")
          scroll(1);
        else if (event.data === "\x1b[5~") scroll(-taskModalBodyViewport());
        else if (event.data === "\x1b[6~") scroll(taskModalBodyViewport());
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
    handleInput,
    invalidate(): void {
      requestRender();
    },
  };
}
