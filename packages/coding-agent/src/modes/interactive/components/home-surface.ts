import { type Component, truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";

export interface HomeSurfaceFacts {
	readonly version: string;
	readonly profile: string;
	readonly model: string;
	readonly skillCount: number;
	readonly diagnosticCount?: number;
}

function columnsFor(width: number): number {
	return Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
}

function center(value: string, width: number): string {
	const clipped = truncateToWidth(value, width, "");
	return `${" ".repeat(Math.max(0, Math.floor((width - visibleWidth(clipped)) / 2)))}${clipped}`;
}

function skillLabel(count: number): string {
	return `${count} ${count === 1 ? "skill" : "skills"}`;
}

/**
 * Idle session surface. Deliberately exposes only next useful facts, not the
 * loader inventory that produced them.
 */
export class HomeSurfaceComponent implements Component {
	private facts: HomeSurfaceFacts;

	constructor(facts: HomeSurfaceFacts) {
		this.facts = facts;
	}

	setFacts(facts: HomeSurfaceFacts): void {
		this.facts = facts;
	}

	invalidate(): void {}

	render(width: number): string[] {
		const columns = columnsFor(width);
		const facts = this.facts;
		const diagnostic =
			facts.diagnosticCount && facts.diagnosticCount > 0 ? ` · ${facts.diagnosticCount} needs review` : "";
		const status = `${facts.profile} · ${facts.model} · ${skillLabel(facts.skillCount)}${diagnostic}`;
		const lines =
			columns < 40
				? [
					theme.bold(theme.fg("accent", "sypi")),
					theme.fg("muted", truncateToWidth(status, columns, "…")),
					theme.fg("text", "type a request"),
					theme.fg("dim", "/ commands · settings"),
				]
				: [
					center(theme.bold(theme.fg("accent", "sypi")), columns),
					center(theme.fg("muted", `personal coding agent · v${facts.version}`), columns),
					"",
					center(theme.fg("text", "type a request to start"), columns),
					center(theme.fg("muted", status), columns),
					center(theme.fg("dim", "/ commands · settings · sessions"), columns),
				];
		return lines.map((line) => theme.surfaceFor("panel", line, columns));
	}
}
