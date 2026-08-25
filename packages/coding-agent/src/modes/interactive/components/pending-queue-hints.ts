import {
  type Component,
  type PointerIntent,
  type RenderContext,
  truncateToWidth,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";

export interface PendingQueueHintsOptions {
  /** Key-display plus description for the dequeue action. */
  readonly editLabel: string;
  /** Key-display plus description for the discard action. */
  readonly removeLabel: string;
  readonly onEdit: () => void;
  readonly onRemove: () => void;
}

const SEPARATOR = " · ";
const HORIZONTAL_PADDING = 1;

function columnsFor(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

/**
 * Pending-queue hint line. Renders the same text the composer keybindings
 * describe and publishes a pointer region per action, so mouse users reach
 * the dequeue/discard handlers keyboard users reach.
 */
export class PendingQueueHintsComponent implements Component {
  private readonly editLabel: string;
  private readonly removeLabel: string;
  private readonly onEdit: () => void;
  private readonly onRemove: () => void;

  constructor(options: PendingQueueHintsOptions) {
    this.editLabel = options.editLabel;
    this.removeLabel = options.removeLabel;
    this.onEdit = options.onEdit;
    this.onRemove = options.onRemove;
  }

  invalidate(): void {}

  render(width: number, context?: RenderContext): string[] {
    const columns = columnsFor(width);
    const availableWidth = Math.max(1, columns - HORIZONTAL_PADDING * 2);
    const clipped = truncateToWidth(
      theme.fg("dim", `${this.editLabel}${SEPARATOR}${this.removeLabel}`),
      availableWidth,
    );
    const line = `${" ".repeat(HORIZONTAL_PADDING)}${clipped}${" ".repeat(HORIZONTAL_PADDING)}`;
    this.publishRegions(context, columns);
    return [line + " ".repeat(Math.max(0, columns - visibleWidth(line)))];
  }

  private publishRegions(context: RenderContext | undefined, columns: number): void {
    if (context === undefined) return;
    const editWidth = visibleWidth(this.editLabel);
    const separatorWidth = visibleWidth(SEPARATOR);
    context.publish({
      id: "queue-hint-edit",
      column: HORIZONTAL_PADDING,
      row: 0,
      width: Math.min(editWidth, Math.max(1, columns - HORIZONTAL_PADDING)),
      height: 1,
      clickOnly: true,
      handlePointer: (intent) => this.handleEditPointer(intent),
    });
    const removeColumn = HORIZONTAL_PADDING + editWidth + separatorWidth;
    if (removeColumn >= columns) return;
    context.publish({
      id: "queue-hint-remove",
      column: removeColumn,
      row: 0,
      width: Math.min(visibleWidth(this.removeLabel), columns - removeColumn),
      height: 1,
      clickOnly: true,
      handlePointer: (intent) => this.handleRemovePointer(intent),
    });
  }

  private handleEditPointer(intent: PointerIntent): void {
    if (intent.kind === "activate") this.onEdit();
  }

  private handleRemovePointer(intent: PointerIntent): void {
    if (intent.kind === "activate") this.onRemove();
  }
}
