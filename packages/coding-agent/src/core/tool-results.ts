import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readProfileBlock, type EffectiveProfileOptions } from "./profile.ts";

export interface ToolResultLimits {
	readonly condenserMinTokens: number;
	readonly searchMinTokens: number;
	readonly webMinTokens: number;
	readonly mysqlKeepRows: number;
	readonly mcpHeadLines: number;
	readonly mcpTailLines: number;
	readonly hardResultBytes: number;
	readonly hardDetailsBytes: number;
}

export const DEFAULT_TOOL_RESULT_LIMITS: ToolResultLimits = {
	condenserMinTokens: 400,
	searchMinTokens: 400,
	webMinTokens: 800,
	mysqlKeepRows: 20,
	mcpHeadLines: 25,
	mcpTailLines: 5,
	hardResultBytes: 131_072,
	hardDetailsBytes: 16_384,
};

/** AgentSession applies these bounds after every extension tool-result hook. */
export const CORE_TOOL_RESULT_POLICY_ACTIVE = true;

function positiveInteger(value: unknown): number | undefined {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** Read validated tool-result limits from the trusted effective profile. */
export function readToolResultLimits(options: EffectiveProfileOptions): ToolResultLimits {
	const block = readProfileBlock(options, "toolresult");
	if (block === undefined) return DEFAULT_TOOL_RESULT_LIMITS;
	const resolve = (key: keyof ToolResultLimits): number =>
		positiveInteger(block[key]) ?? DEFAULT_TOOL_RESULT_LIMITS[key];
	return {
		condenserMinTokens: resolve("condenserMinTokens"),
		searchMinTokens: resolve("searchMinTokens"),
		webMinTokens: resolve("webMinTokens"),
		mysqlKeepRows: resolve("mysqlKeepRows"),
		mcpHeadLines: resolve("mcpHeadLines"),
		mcpTailLines: resolve("mcpTailLines"),
		hardResultBytes: resolve("hardResultBytes"),
		hardDetailsBytes: resolve("hardDetailsBytes"),
	};
}

/** Conservative text-only token estimate shared by preflight result guards. */
export function estimateToolResultTokens(text: string): number {
	return Math.ceil(text.length / 4);
}

const ESCAPE = String.fromCharCode(0x1b);
const BELL = String.fromCharCode(0x07);
const CARRIAGE_RETURN = String.fromCharCode(0x0d);
const TERMINAL_CONTROL = new RegExp(
	`${ESCAPE}\\][\\s\\S]*?(?:${BELL}|${ESCAPE}\\\\)|${ESCAPE}\\[[0-9;?=><!]*[ -/]*[@-~]`,
	"g",
);

/** Remove terminal presentation bytes and make an empty result explicit. */
export function normalizeToolResultText(text: string, isError: boolean): string {
	const unixEol = text.split(`${CARRIAGE_RETURN}\n`).join("\n");
	const rendered = unixEol
		.split("\n")
		.map((line) => {
			const segments = line.split(CARRIAGE_RETURN);
			return segments.at(-1) ?? "";
		})
		.join("\n")
		.replace(TERMINAL_CONTROL, "");
	if (rendered.trim() !== "") return rendered;
	return isError ? "(no output - command failed)" : "(no output)";
}

export interface BoundedText {
	readonly text: string;
	readonly bounded: boolean;
	readonly removedBytes: number;
}

export interface BoundedDetails {
	readonly details: unknown;
	readonly bounded: boolean;
	readonly removedBytes: number;
}

function utf8Prefix(text: string, bytes: number): string {
	const data = Buffer.from(text, "utf8");
	if (data.length <= bytes) return text;
	let end = Math.max(bytes, 0);
	while (end > 0 && (data[end] ?? 0) >> 6 === 0b10) end -= 1;
	return data.subarray(0, end).toString("utf8");
}

function utf8Suffix(text: string, bytes: number): string {
	const data = Buffer.from(text, "utf8");
	if (data.length <= bytes) return text;
	let start = Math.max(data.length - bytes, 0);
	while (start < data.length && (data[start] ?? 0) >> 6 === 0b10) start += 1;
	return data.subarray(start).toString("utf8");
}

/** Bound UTF-8 text without splitting a code point. The marker is included in the byte budget. */
export function boundToolResultText(
	text: string,
	maxBytes: number,
	markerFor?: (removedBytes: number) => string,
): BoundedText {
	const bytes = Buffer.byteLength(text, "utf8");
	if (bytes <= maxBytes) return { text, bounded: false, removedBytes: 0 };
	const removedBytes = bytes - maxBytes;
	const marker = markerFor?.(removedBytes) ?? `\n[sypi: ${removedBytes} bytes elided]\n`;
	const markerBytes = Buffer.byteLength(marker, "utf8");
	if (maxBytes <= markerBytes) {
		return { text: utf8Prefix(marker, maxBytes), bounded: true, removedBytes };
	}
	const remaining = maxBytes - markerBytes;
	const head = Math.ceil(remaining / 2);
	const tail = remaining - head;
	return {
		text: `${utf8Prefix(text, head)}${marker}${utf8Suffix(text, tail)}`,
		bounded: true,
		removedBytes,
	};
}

/** Replace oversized structured details with a bounded diagnostic marker. */
export function boundToolResultDetails(details: unknown, maxBytes: number): BoundedDetails {
	if (details === undefined || details === null) return { details, bounded: false, removedBytes: 0 };
	let serialized: string | undefined;
	try {
		serialized = JSON.stringify(details);
	} catch {
		return { details, bounded: false, removedBytes: 0 };
	}
	if (serialized === undefined) return { details, bounded: false, removedBytes: 0 };
	const bytes = Buffer.byteLength(serialized, "utf8");
	if (bytes <= maxBytes) return { details, bounded: false, removedBytes: 0 };
	const removedBytes = bytes - maxBytes;
	return {
		details: `[sypi: structured details ${removedBytes} bytes over budget]`,
		bounded: true,
		removedBytes,
	};
}

/** Product-state spill seam. Callers choose retention; this class only writes private, atomic payloads. */
export class ToolResultStateStore {
	readonly directory: string;

	constructor(agentDir: string) {
		this.directory = join(agentDir, "toolresult");
	}

	write(original: string): string | undefined {
		try {
			mkdirSync(this.directory, { recursive: true, mode: 0o700 });
			chmodSync(this.directory, 0o700);
			const id = createHash("sha256").update(original).digest("hex").slice(0, 12);
			const path = join(this.directory, `${id}.txt`);
			const temporary = join(this.directory, `.${id}.${process.pid}.tmp`);
			writeFileSync(temporary, original, { encoding: "utf8", mode: 0o600 });
			renameSync(temporary, path);
			return path;
		} catch {
			return undefined;
		}
	}
}

export interface ToolResultLedgerEntry {
	readonly toolName: string;
	readonly originalTokens: number;
	readonly finalTokens: number;
	readonly lossy: boolean;
}

export interface ToolResultSessionLedger {
	record(entry: ToolResultLedgerEntry): void;
	snapshot(): readonly ToolResultLedgerEntry[];
	clear(): void;
}

/** Per-session, in-memory accounting only. No transcript or tool payload is retained. */
export function createToolResultSessionLedger(): ToolResultSessionLedger {
	const entries: ToolResultLedgerEntry[] = [];
	return {
		record(entry): void {
			entries.push({ ...entry });
		},
		snapshot(): readonly ToolResultLedgerEntry[] {
			return entries.map((entry) => ({ ...entry }));
		},
		clear(): void {
			entries.length = 0;
		},
	};
}
