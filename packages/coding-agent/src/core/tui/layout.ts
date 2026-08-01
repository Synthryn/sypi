import { truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import type { LineBuilder } from "./component.ts";

export type Align = "left" | "center" | "right";

export interface Column {
	readonly child: LineBuilder;
	readonly size: number | "grow";
	readonly align?: Align;
}

export interface HstackOptions {
	readonly gap?: number;
	readonly collapseBelow?: number;
}

function fitLine(line: string, width: number): string {
	if (width <= 0) return "";
	return visibleWidth(line) <= width ? line : truncateToWidth(line, width, "…");
}

function alignOffset(align: Align, slack: number): number {
	return align === "right" ? slack : align === "center" ? Math.floor(slack / 2) : 0;
}

function columnWidths(columns: readonly Column[], gap: number, width: number): number[] {
	let available = Math.max(0, width - gap * Math.max(0, columns.length - 1));
	const widths = columns.map(() => 0);
	columns.forEach((column, index) => {
		if (column.size === "grow") return;
		const take = Math.min(Math.max(0, Math.floor(column.size)), available);
		widths[index] = take;
		available -= take;
	});
	const growing = columns.flatMap((column, index) => (column.size === "grow" ? [index] : []));
	if (growing.length === 0) return widths;
	const base = Math.floor(available / growing.length);
	const extra = available % growing.length;
	growing.forEach((index, position) => {
		widths[index] = base + (position < extra ? 1 : 0);
	});
	return widths;
}

function cell(line: string, width: number, align: Align, last: boolean): string {
	const fitted = fitLine(line, width);
	const slack = width - visibleWidth(fitted);
	const lead = alignOffset(align, slack);
	const trail = last ? 0 : slack - lead;
	return " ".repeat(lead) + fitted + " ".repeat(trail);
}

/** Compose fixed and growing columns, stacking them below an optional width floor. */
export function hstack(columns: readonly Column[], options: HstackOptions = {}): LineBuilder {
	const gap = Math.max(0, options.gap ?? 1);
	const collapseBelow = options.collapseBelow ?? 0;
	const separator = " ".repeat(gap);
	return (width) => {
		if (width < collapseBelow) {
			return columns.flatMap((column) => column.child(width).map((line) => fitLine(line, width)));
		}
		const widths = columnWidths(columns, gap, width);
		const rendered = columns.map((column, index) => {
			const columnWidth = widths[index] ?? 0;
			return columnWidth > 0 ? column.child(columnWidth) : [];
		});
		const height = rendered.reduce((maximum, lines) => Math.max(maximum, lines.length), 0);
		const rows: string[] = [];
		for (let row = 0; row < height; row += 1) {
			rows.push(
				columns
					.map((column, index) =>
						cell(
							rendered[index]?.[row] ?? "",
							widths[index] ?? 0,
							column.align ?? "left",
							index === columns.length - 1,
						),
					)
					.join(separator)
					.trimEnd(),
			);
		}
		return rows;
	};
}
