import type { LineBuilder } from "./component.ts";

export const FRAME_HORIZONTAL = "─";

/** Build one horizontal frame rule at live terminal width. */
export function rule(character: string = FRAME_HORIZONTAL): LineBuilder {
	const selected = character === "" ? FRAME_HORIZONTAL : character;
	return (width) => [selected.repeat(Math.max(0, Math.floor(width)))];
}
