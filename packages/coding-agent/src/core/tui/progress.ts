import { truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import type { Foreground, StyledText } from "./span.ts";
import { renderStyledText, styledWidth } from "./span.ts";

/** Spinner glyph for a frame index, including negative indices. */
export function spinnerFrame(tick: number): string {
	const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
	const index = ((Math.trunc(tick) % frames.length) + frames.length) % frames.length;
	return frames[index] ?? frames[0];
}

export interface ProgressRowInput {
	readonly label: StyledText;
	readonly status: StyledText;
	readonly elapsed?: StyledText;
	readonly detail?: StyledText;
}

export interface ProgressOptions {
	readonly collapseBelow?: number;
	readonly empty?: StyledText;
}

function fit(line: string, width: number): string {
	if (width <= 0) return "";
	return visibleWidth(line) <= width ? line : truncateToWidth(line, width, "…");
}

function metaLine(input: ProgressRowInput, fg: Foreground): string {
	const parts: StyledText[] = [input.status];
	if (input.elapsed !== undefined) parts.push(" · ", input.elapsed);
	let output = renderStyledText(parts, { fg, bg: (_role, text) => text });
	if (input.detail !== undefined) output += `  ${renderStyledText(input.detail, { fg, bg: (_role, text) => text })}`;
	return output;
}

function linesFor(
	input: ProgressRowInput,
	labelColumn: number,
	width: number,
	collapseBelow: number,
	fg: Foreground,
): string[] {
	const meta = metaLine(input, fg);
	if (collapseBelow > 0 && width < collapseBelow) {
		return [fit(renderStyledText(input.label, { fg, bg: (_role, text) => text }), width), fit(`  ${meta}`, width)];
	}
	const label = renderStyledText(input.label, { fg, bg: (_role, text) => text });
	const pad = " ".repeat(Math.max(0, labelColumn - styledWidth(input.label)));
	return [fit(`${label}${pad}  ${meta}`, width)];
}

/** Render compact aligned progress rows without leaking host TUI policy. */
export function progressList(rows: readonly ProgressRowInput[], fg: Foreground, options: ProgressOptions = {}) {
	const collapseBelow = options.collapseBelow ?? 0;
	return (width: number): string[] => {
		if (rows.length === 0) return [fit(renderStyledText(options.empty ?? "no active items", { fg, bg: (_role, text) => text }), width)];
		const labelColumn = Math.max(1, ...rows.map((row) => styledWidth(row.label)));
		return rows.flatMap((row) => linesFor(row, labelColumn, width, collapseBelow, fg));
	};
}
