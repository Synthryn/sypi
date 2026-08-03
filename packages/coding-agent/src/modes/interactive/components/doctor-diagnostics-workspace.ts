import {
	SelectList,
	clampLines,
	type CancelClaim,
	type Component,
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
import { getSelectListTheme } from "../theme/theme.ts";

const BOARD_LEGEND = "up/down or wheel move  enter/click inspect  esc close";
const DETAIL_LEGEND = "enter or esc back";
const RECHECK_ID = "recheck";
const EMPTY_ITEM_ID = "empty";
const MAX_VISIBLE = 8;

export interface DiagnosticsItem extends SelectItem {
	readonly severity: DoctorDiagnosticHealth;
	readonly detail: readonly string[];
}

export interface DiagnosticsBoard extends Component {
	readonly inputLayer: TuiInputLayer;
	readonly cancelClaim: CancelClaim;
	currentHint(): string;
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
	let list: SelectList;

	const rows = (): SelectItem[] => {
		const entries: SelectItem[] = [
			{
				value: RECHECK_ID,
				label: "Recheck diagnostics",
				description: "read current runtime facts again; no configuration is changed",
			},
		];
		if (items.length === 0) {
			entries.push({
				value: EMPTY_ITEM_ID,
				label: "No checks reported",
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
			} else if (item.value !== EMPTY_ITEM_ID) {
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
			if (detail !== undefined) {
				return clampLines(
					[paintHealth(detail.severity, `${healthLabel(detail.severity)} - ${detail.label}`), "", ...detail.detail],
					width,
				);
			}
			return clampLines(list.render(width, context), width);
		},
		handleInput,
		invalidate(): void {
			list.invalidate();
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
			title: "Health check",
			legend: () => [board?.currentHint() ?? BOARD_LEGEND],
			cancelValue: () => undefined,
		},
		dialog: options.showReport,
		headless: options.showReport,
	});
}
