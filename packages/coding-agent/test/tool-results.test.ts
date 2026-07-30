import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	boundToolResultText,
	boundToolResultDetails,
	createToolResultSessionLedger,
	DEFAULT_TOOL_RESULT_LIMITS,
	estimateToolResultTokens,
	normalizeToolResultText,
	readToolResultLimits,
	ToolResultStateStore,
} from "../src/core/tool-results.ts";

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
	const root = mkdtempSync(join(tmpdir(), "sypi-tool-results-"));
	roots.push(root);
	return root;
}

describe("tool-result profile limits", () => {
	it("accepts safe overrides and rejects invalid values", () => {
		const root = tempRoot();
		const agentDir = join(root, "state");
		const cwd = join(root, "project");
		const profileDir = join(agentDir, "profiles");
		mkdirSync(profileDir, { recursive: true });
		writeFileSync(
			join(profileDir, "personal.json"),
			JSON.stringify({ toolresult: { condenserMinTokens: 99, hardResultBytes: -1 } }),
		);
		const limits = readToolResultLimits({ cwd, agentDir, projectTrusted: false });
		expect(limits.condenserMinTokens).toBe(99);
		expect(limits.hardResultBytes).toBe(DEFAULT_TOOL_RESULT_LIMITS.hardResultBytes);
	});

	it("does not read project limits until project trust is explicit", () => {
		const root = tempRoot();
		const agentDir = join(root, "state");
		const cwd = join(root, "project");
		mkdirSync(join(cwd, ".sypi"), { recursive: true });
		writeFileSync(
			join(cwd, ".sypi", "profile.json"),
			JSON.stringify({ toolresult: { condenserMinTokens: 3 } }),
		);
		expect(readToolResultLimits({ cwd, agentDir, projectTrusted: false }).condenserMinTokens).toBe(
			DEFAULT_TOOL_RESULT_LIMITS.condenserMinTokens,
		);
		expect(readToolResultLimits({ cwd, agentDir, projectTrusted: true }).condenserMinTokens).toBe(3);
	});
});

describe("tool-result bounds", () => {
	it("normalizes terminal output and preserves its final rendered line", () => {
		const escape = String.fromCharCode(0x1b);
		expect(normalizeToolResultText(`${escape}[31mred${escape}[0m`, false)).toBe("red");
		expect(normalizeToolResultText("loading 10%\rloading 100%", false)).toBe("loading 100%");
		expect(normalizeToolResultText(" \n", false)).toBe("(no output)");
		expect(normalizeToolResultText("", true)).toBe("(no output - command failed)");
	});

	it("keeps UTF-8 valid and never exceeds byte budget", () => {
		const bounded = boundToolResultText("first 🙂".repeat(20), 39);
		expect(bounded.bounded).toBe(true);
		expect(Buffer.byteLength(bounded.text, "utf8")).toBeLessThanOrEqual(39);
		expect(bounded.text).not.toContain("\uFFFD");
		expect(estimateToolResultTokens("12345")).toBe(2);
	});

	it("replaces oversized structured details", () => {
		const bounded = boundToolResultDetails({ secret: "x".repeat(100) }, 16);
		expect(bounded.bounded).toBe(true);
		expect(bounded.details).toContain("structured details");
	});
});

describe("tool-result private state", () => {
	it("writes content-addressed owner-only files below agent state", () => {
		const root = tempRoot();
		const store = new ToolResultStateStore(join(root, "state"));
		const path = store.write("secret payload");
		expect(path).toBeDefined();
		expect(path?.startsWith(store.directory)).toBe(true);
		expect(readFileSync(path ?? "", "utf8")).toBe("secret payload");
		expect(statSync(path ?? "").mode & 0o777).toBe(0o600);
		expect(statSync(store.directory).mode & 0o777).toBe(0o700);
	});
});

describe("tool-result session ledger", () => {
	it("retains only per-session accounting copies", () => {
		const ledger = createToolResultSessionLedger();
		ledger.record({ toolName: "bash", originalTokens: 10, finalTokens: 2, lossy: true });
		const snapshot = ledger.snapshot();
		expect(snapshot).toEqual([{ toolName: "bash", originalTokens: 10, finalTokens: 2, lossy: true }]);
		ledger.clear();
		expect(ledger.snapshot()).toEqual([]);
	});
});
