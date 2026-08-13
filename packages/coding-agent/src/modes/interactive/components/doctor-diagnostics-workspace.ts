import {
  clampLines,
  getKeybindings,
  type CancelClaim,
  type Component,
  type PointerIntent,
  type RenderContext,
  type SelectItem,
  type SelectListTheme,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import type { ExtensionCommandContext } from "../../../core/extensions/types.ts";
import {
  type DiagnosticGroup,
  type DiagnosticsWorkspace,
  type DoctorDiagnosticHealth,
} from "../../../core/doctor-diagnostics.ts";
import {
  COMMIT_BINDING,
  CURSOR_BINDING,
  DISMISS_BINDING,
  type Binding,
} from "../../../core/tui/list-surface-event.ts";
import { legendLine } from "../../../core/tui/legend.ts";
import { Picker } from "../../../core/tui/picker.ts";
import { ScrollFrame } from "../../../core/tui/scroll-frame.ts";
import { getSelectListTheme } from "../theme/theme.ts";

const BOARD_LEGEND = "↑↓/wheel move  enter/click inspect  esc close";
const BOARD_BINDINGS = [
  CURSOR_BINDING,
  { ...COMMIT_BINDING, action: "inspect" },
  DISMISS_BINDING,
] satisfies readonly Binding[];
// In detail view enter/esc unwind to the list rather than closing the board,
// so the legend has to say "back" — "close" would advertise the wrong outcome.
const DETAIL_LEGEND = "↑↓ pgup/pgdn or wheel scroll  enter/q/esc back";
const RECHECK_ID = "recheck";
const EMPTY_ITEM_ID = "empty";
const MAX_VISIBLE = 8;
/** Detail rows visible inside the board; matches the list footprint so it never exceeds the frame. */
const DETAIL_MAX_VISIBLE = 8;

export interface DiagnosticsItem extends SelectItem {
  readonly severity: DoctorDiagnosticHealth;
  readonly detail: readonly string[];
}

export interface DiagnosticsBoard extends Component {
  readonly inputLayer: TuiInputLayer;
  readonly cancelClaim: CancelClaim;
  currentHint(width?: number): string;
  handleInput(data: string): void;
}

export interface OpenDiagnosticsWorkspaceOptions {
  readonly readWorkspace: () => DiagnosticsWorkspace;
  readonly showReport: () => Promise<void>;
}

function groupSeverity(group: DiagnosticGroup): DoctorDiagnosticHealth {
  if (group.rows.some((row) => row.severity === "fail")) return "fail";
  if (group.rows.some((row) => row.severity === "warn")) return "warn";
  return "ok";
}

// The board row label already carries the severity word; the summary repeats
// only the glyph so "warning" is mentioned once per row.
function groupSummary(group: DiagnosticGroup): string {
  const affected = group.rows.filter((row) => row.severity !== "ok");
  if (affected.length === 0)
    return `${group.rows.length} check${group.rows.length === 1 ? "" : "s"}`;
  return affected.map((row) => `${row.glyph} ${row.summary}`).join("; ");
}

function groupDetail(group: DiagnosticGroup): readonly string[] {
  return group.rows.flatMap((row) => [
    `${row.glyph} ${row.label}: ${row.title}`,
    `  ${row.summary}`,
    ...row.detail.map((line) => `  ${line}`),
    ...(row.nextAction === undefined ? [] : [`  ${row.nextAction}`]),
  ]);
}

function healthLabel(health: DoctorDiagnosticHealth): string {
  if (health === "fail") return "failed";
  if (health === "warn") return "warning";
  return "ok";
}

/** Build Settings Diagnostics entries from the doctor extension's read-only facts. */
export function diagnosticsItems(workspace: DiagnosticsWorkspace): DiagnosticsItem[] {
  return workspace.groups.map((group) => {
    const severity = groupSeverity(group);
    return {
      value: group.id,
      label: group.label,
      description: groupSummary(group),
      severity,
      detail: groupDetail(group),
    };
  });
}

/** Build the package-owned Settings Diagnostics board. */
export function createDiagnosticsBoard(
  initialItems: readonly DiagnosticsItem[],
  recheck: () => readonly DiagnosticsItem[],
  listTheme: SelectListTheme,
  done: () => void,
  requestRender: () => void = () => {},
  paintHealth: (health: DoctorDiagnosticHealth, text: string) => string = (_health, text) => text,
): DiagnosticsBoard {
  let items = [...initialItems];
  let selectedIndex = 0;
  let detail: DiagnosticsItem | undefined;
  let detailFrame: ScrollFrame | undefined;
  let list: Picker<string>;

  const rows = (): SelectItem[] => {
    const entries: SelectItem[] = [
      {
        value: RECHECK_ID,
        label: "recheck diagnostics",
        description: "read current runtime facts again; no configuration is changed",
      },
    ];
    if (items.length === 0) {
      entries.push({
        value: EMPTY_ITEM_ID,
        label: "no checks reported",
        description: "recheck to read the current runtime facts",
        disabled: true,
      });
      return entries;
    }
    entries.push(
      ...items.map(({ severity, ...item }) => ({
        ...item,
        label: `${item.label} - ${paintHealth(severity, healthLabel(severity))}`,
      })),
    );
    return entries;
  };
  const buildList = (): Picker<string> => {
    const built = new Picker<string>({
      items: rows(),
      selectedIndex,
      theme: listTheme,
      layout: {
        minPrimaryColumnWidth: 20,
        maxPrimaryColumnWidth: 32,
        regionIdPrefix: "select-item",
      },
      maxVisibleRows: MAX_VISIBLE,
      legend: false,
      emptyState: "no checks reported",
      onSelectionChange: ({ index }): void => {
        selectedIndex = index;
      },
      onSelect: ({ value }): void => {
        if (value === RECHECK_ID) {
          items = [...recheck()];
          selectedIndex = 0;
          list = buildList();
        } else if (value !== EMPTY_ITEM_ID) {
          detail = items.find((candidate) => candidate.value === value);
          detailFrame =
            detail === undefined
              ? undefined
              : new ScrollFrame({
                  lines: detailContent(detail),
                  columns: 1,
                  rows: DETAIL_MAX_VISIBLE + 1,
                  id: "doctor-detail-scroll",
                  scrollbar: false,
                  overflowHint: (state) =>
                    listTheme.scrollInfo(
                      `(${state.offset + 1}-${Math.min(
                        state.offset + state.viewportRows,
                        state.contentRows,
                      )}/${state.contentRows})`,
                    ),
                });
        }
        requestRender();
      },
      onCancel: done,
    });
    return built;
  };

  const detailContent = (item: DiagnosticsItem): string[] => [
    paintHealth(item.severity, `${healthLabel(item.severity)} - ${item.label}`),
    "",
    ...item.detail,
  ];
  const scrollDetail = (delta: number): void => {
    if (detailFrame === undefined) return;
    const previous = detailFrame.scrollOffset;
    detailFrame.scrollBy(delta);
    if (detailFrame.scrollOffset !== previous) {
      requestRender();
    }
  };
  const backOrClose = (): void => {
    if (detail === undefined) done();
    else {
      detail = undefined;
      detailFrame?.dispose();
      detailFrame = undefined;
      requestRender();
    }
  };
  const detailContext = (context: RenderContext): RenderContext => ({
    publish: (region): void => {
      if (region.id !== "doctor-detail-scroll-viewport") {
        context.publish(region);
        return;
      }
      context.publish({
        id: "doctor-detail-scroll",
        column: region.column,
        row: region.row,
        width: region.width,
        height: region.height,
        handlePointer: (intent: PointerIntent): void => {
          if (intent.kind === "dismiss") backOrClose();
          else region.handlePointer(intent);
        },
      });
    },
    offset: (rowOffset, columns = 0): RenderContext =>
      detailContext(context.offset(rowOffset, columns)),
    ...(context.setBounds === undefined
      ? {}
      : {
          setBounds: (bounds, anchor): void => context.setBounds?.(bounds, anchor),
        }),
  });
  const renderDetail = (width: number, context?: RenderContext): string[] => {
    detailFrame?.setViewport(width, DETAIL_MAX_VISIBLE + 1);
    return (
      detailFrame?.render(width, context === undefined ? undefined : detailContext(context)) ?? []
    );
  };
  const handleInput = (data: string): void => {
    if (detail === undefined) {
      list.handleInput(data);
      return;
    }
    const kb = getKeybindings();
    if (
      kb.matches(data, "tui.select.confirm") ||
      kb.matches(data, "tui.select.cancel") ||
      data === "\n" ||
      data === "q"
    ) {
      backOrClose();
      return;
    }
    if (kb.matches(data, "tui.select.up")) {
      scrollDetail(-1);
      return;
    }
    if (kb.matches(data, "tui.select.down")) {
      scrollDetail(1);
      return;
    }
    if (kb.matches(data, "tui.select.pageUp")) {
      scrollDetail(-DETAIL_MAX_VISIBLE);
      return;
    }
    if (kb.matches(data, "tui.select.pageDown")) {
      scrollDetail(DETAIL_MAX_VISIBLE);
    }
  };
  const inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event): void => {
      if (event.type === "key") handleInput(event.data);
    },
  };
  const cancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: () => true,
    settle: backOrClose,
  };
  list = buildList();

  return {
    inputLayer,
    cancelClaim,
    currentHint: (width?: number): string =>
      detail === undefined
        ? width === undefined
          ? BOARD_LEGEND
          : legendLine(BOARD_BINDINGS, width)
        : DETAIL_LEGEND,
    render(width: number, context?: RenderContext): string[] {
      if (detail !== undefined) return renderDetail(width, context);
      return clampLines(list.render(width, context), width);
    },
    handleInput,
    invalidate(): void {
      list.invalidate();
      detailFrame?.invalidate();
    },
  };
}

/** Open the package-owned Settings Diagnostics route through the public board API. */
export async function openDiagnosticsWorkspace(
  ctx: ExtensionCommandContext,
  options: OpenDiagnosticsWorkspaceOptions,
): Promise<void> {
  const readItems = (): DiagnosticsItem[] => diagnosticsItems(options.readWorkspace());
  let board: DiagnosticsBoard | undefined;
  if (typeof ctx.ui.runBoard !== "function") {
    await options.showReport();
    return;
  }
  await ctx.ui.runBoard<void>({
    factory: (tui, theme, _keybindings, done) => {
      const paintHealth = (health: DoctorDiagnosticHealth, text: string): string =>
        theme.fg(health === "ok" ? "success" : health === "warn" ? "warning" : "error", text);
      board = createDiagnosticsBoard(
        readItems(),
        readItems,
        getSelectListTheme(),
        done,
        () => tui.requestRender(),
        paintHealth,
      );
      return board;
    },
    frame: {
      title: "health check",
      legend: (width) => [board?.currentHint(width) ?? legendLine(BOARD_BINDINGS, width)],
      cancelValue: () => undefined,
    },
    dialog: options.showReport,
    headless: options.showReport,
  });
}
