import {
  clampLines,
  getSelectListTheme,
  type ExtensionCommandContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  SelectList,
  type CancelClaim,
  type Component,
  type RenderContext,
  type SelectItem,
  type SelectListTheme,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import { buildReport, type DoctorSeams, type Health } from "./probes.ts";
import { renderReport } from "./render.ts";
import { recheckDiagnostics, type DiagnosticGroup, type DiagnosticsWorkspace } from "./settings.ts";

const BOARD_LEGEND = "up/down or wheel move  enter/click inspect  esc close";
const DETAIL_LEGEND = "enter or esc back";
const RECHECK_ID = "recheck";
const MAX_VISIBLE = 8;

export interface DiagnosticsItem extends SelectItem {
  readonly detail: readonly string[];
}

export interface DiagnosticsBoard extends Component {
  readonly inputLayer: TuiInputLayer;
  readonly cancelClaim: CancelClaim;
  currentHint(): string;
  handleInput(data: string): void;
}

function groupSeverity(group: DiagnosticGroup): Health {
  if (group.rows.some((row) => row.severity === "fail")) return "fail";
  if (group.rows.some((row) => row.severity === "warn")) return "warn";
  return "ok";
}

function groupSummary(group: DiagnosticGroup): string {
  const affected = group.rows.filter((row) => row.severity !== "ok");
  if (affected.length === 0) return `ok - ${group.rows.length} checks`;
  return affected.map((row) => `${row.glyph} ${row.label}: ${row.summary}`).join("; ");
}

function groupDetail(group: DiagnosticGroup): readonly string[] {
  return group.rows.flatMap((row) => [
    `${row.glyph} ${row.label}: ${row.title}`,
    `  ${row.summary}`,
    ...row.detail.map((line) => `  ${line}`),
    ...(row.nextAction === undefined ? [] : [`  ${row.nextAction}`]),
  ]);
}

/** Build Settings Diagnostics entries from the doctor extension's read-only facts. */
export function diagnosticsItems(workspace: DiagnosticsWorkspace): DiagnosticsItem[] {
  return workspace.groups.map((group) => {
    const severity = groupSeverity(group);
    return {
      value: group.id,
      label: `${group.label} - ${severity}`,
      description: groupSummary(group),
      detail: groupDetail(group),
    };
  });
}

/** Build the public-TUI component used by the package-owned centered board host. */
export function createDiagnosticsBoard(
  initialItems: readonly DiagnosticsItem[],
  recheck: () => readonly DiagnosticsItem[],
  listTheme: SelectListTheme,
  done: () => void,
  requestRender: () => void = () => {},
): DiagnosticsBoard {
  let items = [...initialItems];
  let selectedIndex = 0;
  let detail: DiagnosticsItem | undefined;
  let list: SelectList;

  const rows = (): SelectItem[] => [
    {
      value: RECHECK_ID,
      label: "Recheck diagnostics",
      description: "read current runtime facts again; no configuration is changed",
    },
    ...items,
  ];
  const buildList = (): SelectList => {
    const built = new SelectList(rows(), MAX_VISIBLE, listTheme, {
      minPrimaryColumnWidth: 20,
      maxPrimaryColumnWidth: 32,
    });
    built.setSelectedIndex(selectedIndex);
    built.onSelectionChange = (item): void => {
      const index = rows().findIndex((candidate) => candidate.value === item.value);
      if (index >= 0) selectedIndex = index;
    };
    built.onSelect = (item): void => {
      if (item.value === RECHECK_ID) {
        items = [...recheck()];
        selectedIndex = 0;
        list = buildList();
      } else {
        detail = items.find((candidate) => candidate.value === item.value);
      }
      requestRender();
    };
    built.onCancel = done;
    return built;
  };

  const backOrClose = (): void => {
    if (detail === undefined) done();
    else {
      detail = undefined;
      requestRender();
    }
  };
  const handleInput = (data: string): void => {
    if (detail === undefined) {
      list.handleInput(data);
      return;
    }
    if (data === "\r" || data === "\n" || data === "q" || data === "\x1b") backOrClose();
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
    currentHint: (): string => (detail === undefined ? BOARD_LEGEND : DETAIL_LEGEND),
    render(width: number, context?: RenderContext): string[] {
      if (detail !== undefined) return clampLines([detail.label, "", ...detail.detail], width);
      return clampLines(list.render(width, context), width);
    },
    handleInput,
    invalidate(): void {
      list.invalidate();
    },
  };
}

function notifyLevel(overall: Health): "info" | "warning" | "error" {
  if (overall === "fail") return "error";
  if (overall === "warn") return "warning";
  return "info";
}

/** Open the extension-owned Settings Diagnostics route through the public board API. */
export async function openDiagnosticsWorkspace(
  ctx: ExtensionCommandContext,
  seamsFor: (cwd: string, toolNames?: readonly string[]) => DoctorSeams,
  toolNames: readonly string[] | undefined,
): Promise<void> {
  const readReport = () => buildReport(seamsFor(ctx.cwd, toolNames));
  const readItems = (): DiagnosticsItem[] =>
    diagnosticsItems(recheckDiagnostics(seamsFor(ctx.cwd, toolNames)));
  const notifyReport = async (): Promise<void> => {
    const report = readReport();
    ctx.ui.notify(renderReport(report), notifyLevel(report.overall));
  };
  let board: DiagnosticsBoard | undefined;
  await ctx.ui.runBoard<void>({
    factory: (tui, _theme, _keybindings, done) => {
      board = createDiagnosticsBoard(readItems(), readItems, getSelectListTheme(), done, () =>
        tui.requestRender(),
      );
      return board;
    },
    frame: {
      title: "Settings Diagnostics",
      legend: () => [board?.currentHint() ?? BOARD_LEGEND],
      cancelValue: () => undefined,
    },
    dialog: notifyReport,
    headless: notifyReport,
  });
}
