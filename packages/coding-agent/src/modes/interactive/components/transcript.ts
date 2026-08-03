import { Container, Spacer, Text, type Component, type RenderContext, visibleWidth } from "@synthryn/sypi-tui";
import { clampLines } from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";

export type TranscriptRowState = "settled" | "live" | "final" | "late-result";

export type TranscriptOutcome = "complete" | "interrupted" | "failed";

export interface TranscriptRow {
	readonly component: Component;
	readonly state: TranscriptRowState;
	readonly outcome?: TranscriptOutcome;
}

export interface TranscriptOpenRequest {
	readonly index: number;
	readonly row: TranscriptRow;
}

export interface TranscriptViewport {
	readonly columns: number;
	readonly rows: number;
}

export interface TranscriptWindow {
	readonly lines: readonly string[];
	readonly offset: number;
	readonly contentColumns: number;
	readonly hasOverflow: boolean;
}

const SCROLLBAR_COLUMNS = 2;

const EMPTY_TRANSCRIPT = "no messages yet — type a request and press enter";

const TRANSCRIPT_LEGEND = ["enter send", "esc cancel"] as const;

function columnsFor(value: number): number {
	return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function rowsFor(value: number): number {
	return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function isStable(state: TranscriptRowState): boolean {
	return state !== "live";
}

/**
 * Status/banner rows (spacers and one-line notices like "now acting as X")
 * are transcript filler, not message content: they must never open as a
 * fullscreen surface.
 */
function isNoticeRow(component: Component): boolean {
	return component instanceof Text || component instanceof Spacer;
}

function followVisibleRow(offset: number, selectedRow: number | undefined, total: number, budget: number): number {
	const maximum = Math.max(0, total - budget);
	if (selectedRow === undefined || !Number.isFinite(selectedRow)) {
		return Math.min(Math.max(0, Math.floor(offset)), maximum);
	}
	const selected = Math.min(Math.max(0, Math.floor(selectedRow)), Math.max(0, total - 1));
	let next = Math.min(Math.max(0, Math.floor(offset)), maximum);
	if (selected < next) next = selected;
	if (selected >= next + budget) next = selected - budget + 1;
	return Math.min(Math.max(0, next), maximum);
}

function padForScrollbar(line: string, width: number): string {
	return `${line}${" ".repeat(Math.max(0, width - visibleWidth(line)))} |`;
}

/**
 * Package transcript seam. Settled rows are never reopened; only the live
 * tail may repaint until its producer reaches a final state.
 */
export class TranscriptComponent extends Container {
	private rows: TranscriptRow[] = [];
	private readonly onOpen: ((request: TranscriptOpenRequest) => void) | undefined;
	/** Rows scrolled up from the live tail; 0 follows the newest content. */
	private scroll = 0;

	constructor(options: { onOpen?: (request: TranscriptOpenRequest) => void } = {}) {
		super();
		this.onOpen = options.onOpen;
	}

	legend(): readonly string[] {
		return TRANSCRIPT_LEGEND;
	}

	/** Whether the transcript holds message rows (vs. its empty placeholder).
	 *  Lets the viewport layout reserve rows for streamed content on short
	 *  terminals without stealing the home surface when idle. */
	hasContent(): boolean {
		return this.rows.length > 0;
	}

	/** Rows scrolled up from the live tail; the viewport layout windows by this. */
	get scrollOffset(): number {
		return this.scroll;
	}

	/** Reconcile the scroll offset after the viewport clamps it to its window. */
	setScrollOffset(offset: number): void {
		this.scroll = Math.max(0, Math.floor(offset));
	}

	/** One wheel notch: positive reveals older lines, negative returns to the tail. */
	scrollBy(delta: -1 | 1): void {
		const next = Math.max(0, this.scroll + delta);
		if (next !== this.scroll) this.scroll = next;
	}

	snapshot(): readonly TranscriptRow[] {
		return this.rows.map((row) => ({ ...row }));
	}

	openRow(index: number): boolean {
		const row = this.rows[index];
		if (row === undefined || this.onOpen === undefined) return false;
		if (isNoticeRow(row.component)) return false;
		this.onOpen({ index, row });
		return true;
	}

	stablePrefixLength(): number {
		const firstLive = this.rows.findIndex((row) => !isStable(row.state));
		return firstLive === -1 ? this.rows.length : firstLive;
	}

	appendSettled(component: Component, outcome: TranscriptOutcome = "complete"): void {
		this.append(component, "settled", outcome);
	}

	beginLive(component: Component): void {
		this.append(component, "live");
	}

	appendLive(component: Component): void {
		this.append(component, "live");
	}

	finalize(component: Component, outcome: TranscriptOutcome = "complete"): void {
		this.transition(component, "final", outcome);
	}

	completeLateResult(component: Component, outcome: TranscriptOutcome = "complete"): void {
		this.transition(component, "late-result", outcome);
	}

	/** Insert a finished entry before the repaintable tail, preserving its prefix boundary. */
	appendLateResult(component: Component, outcome: TranscriptOutcome = "complete"): void {
		const liveIndex = this.rows.findIndex((row) => row.state === "live");
		const index = liveIndex === -1 ? this.rows.length : liveIndex;
		this.rows.splice(index, 0, { component, state: "late-result", outcome });
		this.children.splice(index, 0, component);
	}

	interruptLive(): void {
		for (let index = 0; index < this.rows.length; index += 1) {
			const row = this.rows[index];
			if (row?.state === "live") {
				this.rows[index] = { component: row.component, state: "final", outcome: "interrupted" };
			}
		}
	}

	override addChild(component: Component): void {
		this.appendSettled(component);
	}

	override removeChild(component: Component): void {
		const index = this.children.indexOf(component);
		if (index === -1) return;
		this.children.splice(index, 1);
		this.rows.splice(index, 1);
	}

	override clear(): void {
		this.rows = [];
		super.clear();
	}

	override render(width: number, context?: RenderContext): string[] {
		const columns = columnsFor(width);
		if (this.rows.length === 0) {
			return this.paint(
				clampLines(
				[theme.fg("dim", EMPTY_TRANSCRIPT), theme.fg("dim", TRANSCRIPT_LEGEND.join(" · "))],
				columns,
				),
				columns,
			);
		}
		return this.paint(this.renderRows(columns, context), columns);
	}

	/**
	 * Narrow transcript viewport for deterministic artifact proof. A scrollbar
	 * reserves columns only after content has overflowed its row budget.
	 */
	renderViewport(viewport: TranscriptViewport, selectedRow?: number): TranscriptWindow {
		const columns = columnsFor(viewport.columns);
		const budget = rowsFor(viewport.rows);
		const full = this.paint(this.renderRows(columns), columns);
		if (full.length <= budget) {
			return { lines: full, offset: 0, contentColumns: columns, hasOverflow: false };
		}

		const contentColumns = Math.max(1, columns - SCROLLBAR_COLUMNS);
		const reflowed = this.renderRows(contentColumns);
		const offset = followVisibleRow(0, selectedRow, reflowed.length, budget);
		const lines = reflowed.slice(offset, offset + budget).map((line) => padForScrollbar(line, contentColumns));
		return { lines: this.paint(clampLines(lines, columns), columns), offset, contentColumns, hasOverflow: true };
	}

	private append(component: Component, state: TranscriptRowState, outcome?: TranscriptOutcome): void {
		this.rows.push({ component, state, ...(outcome === undefined ? {} : { outcome }) });
		this.children.push(component);
	}

	private transition(component: Component, state: TranscriptRowState, outcome: TranscriptOutcome): void {
		const index = this.rows.findIndex((row) => row.component === component);
		if (index === -1) return;
		this.rows[index] = { component, state, outcome };
	}

	private renderRows(columns: number, context?: RenderContext): string[] {
		if (this.rows.length === 0) {
			return clampLines(
				[theme.fg("dim", EMPTY_TRANSCRIPT), theme.fg("dim", TRANSCRIPT_LEGEND.join(" · "))],
				columns,
			);
		}
		const lines: string[] = [];
		for (const [index, row] of this.rows.entries()) {
			const childContext = context?.offset(lines.length);
			const rendered = clampLines(row.component.render(columns, childContext), columns);
			// Notice rows are not message content and never open fullscreen.
			if (!isNoticeRow(row.component)) {
				context?.publish({
					id: `transcript-row-${index}`,
					column: 0,
					row: lines.length,
					width: columns,
					height: rendered.length,
					handlePointer: (intent) => {
						if (intent.kind === "activate") this.openRow(index);
						else if (intent.kind === "scroll") this.scrollBy(intent.delta);
					},
				});
			}
			lines.push(...rendered);
		}
		return lines;
	}

	private paint(lines: readonly string[], columns: number): string[] {
		return lines.map((line) => theme.surfaceFor("transcript", line, columns));
	}
}
