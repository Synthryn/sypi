import { truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";

export { truncateToWidth, visibleWidth };

/** Clamp rendered lines to terminal columns so one bad surface cannot crash the renderer. */
export function clampLines(lines: readonly string[], width: number): string[] {
	const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
	return lines.map((line) =>
		visibleWidth(line) <= columns ? line : truncateToWidth(line, columns, "…"),
	);
}
