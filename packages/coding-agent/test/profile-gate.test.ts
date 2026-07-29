import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DefaultPackageManager } from "../src/core/package-manager.ts";
import { extensionGateName, readExtensionGate } from "../src/core/profile-gate.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

let agentDir: string;
let cwd: string;

beforeEach(() => {
	const root = mkdtempSync(join(tmpdir(), "pi-profile-gate-"));
	agentDir = join(root, "agent");
	cwd = join(root, "project");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
	rmSync(join(agentDir, ".."), { recursive: true, force: true });
});

function writeProfile(name: string, body: unknown): void {
	const dir = join(agentDir, "sypi", "profiles");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, `${name}.json`), JSON.stringify(body));
}

function setActive(name: string): void {
	const dir = join(agentDir, "sypi");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "state.json"), JSON.stringify({ activeProfile: name }));
}

function pin(name: string): void {
	const dir = join(cwd, ".pi", "sypi");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "profile"), `${name}\n`);
}

function extPath(name: string): string {
	return join(cwd, "extensions", name, "index.ts");
}

describe("extensionGateName", () => {
	it("names a directory extension for its directory and a single-file one for its stem", () => {
		expect(extensionGateName(join("a", "b", "sypi-web", "index.ts"))).toBe("sypi-web");
		expect(extensionGateName(join("a", "b", "sypi-web", "index.js"))).toBe("sypi-web");
		expect(extensionGateName(join("a", "b", "sypi-web.ts"))).toBe("sypi-web");
		expect(extensionGateName(join("a", "b", "sypi-web.js"))).toBe("sypi-web");
	});
});

describe("readExtensionGate", () => {
	it("defaults to enabled: no state, no profile, no gate", () => {
		expect(readExtensionGate(cwd, agentDir).allows(extPath("sypi-web"))).toBe(true);
		writeProfile("personal", {});
		expect(readExtensionGate(cwd, agentDir).allows(extPath("sypi-web"))).toBe(true);
		writeProfile("personal", { extensions: {} });
		expect(readExtensionGate(cwd, agentDir).allows(extPath("sypi-web"))).toBe(true);
	});

	it("honors a disabled blacklist and an enabled whitelist", () => {
		writeProfile("personal", { extensions: { disabled: ["sypi-web"] } });
		let gate = readExtensionGate(cwd, agentDir);
		expect(gate.allows(extPath("sypi-web"))).toBe(false);
		expect(gate.allows(extPath("sypi-mcp"))).toBe(true);

		writeProfile("personal", { extensions: { enabled: ["sypi-mcp"] } });
		gate = readExtensionGate(cwd, agentDir);
		expect(gate.allows(extPath("sypi-mcp"))).toBe(true);
		expect(gate.allows(extPath("sypi-web"))).toBe(false);
	});

	it("gates a single-file extension by its stem", () => {
		writeProfile("personal", { extensions: { disabled: ["solo"] } });
		const gate = readExtensionGate(cwd, agentDir);
		expect(gate.allows(join(agentDir, "extensions", "solo.ts"))).toBe(false);
		expect(gate.allows(join(agentDir, "extensions", "other.ts"))).toBe(true);
	});

	it("reads the active profile from state.json", () => {
		setActive("work");
		writeProfile("work", { extensions: { disabled: ["sypi-web"] } });
		expect(readExtensionGate(cwd, agentDir).allows(extPath("sypi-web"))).toBe(false);
	});

	it("lets a project pin override state.json", () => {
		setActive("personal");
		writeProfile("personal", {});
		writeProfile("pinned", { extensions: { disabled: ["sypi-web"] } });
		pin("pinned");
		expect(readExtensionGate(cwd, agentDir).allows(extPath("sypi-web"))).toBe(false);
	});

	it("fails open on malformed state, profile, or gate", () => {
		mkdirSync(join(agentDir, "sypi"), { recursive: true });
		writeFileSync(join(agentDir, "sypi", "state.json"), "{ truncated");
		expect(readExtensionGate(cwd, agentDir).allows(extPath("sypi-web"))).toBe(true);

		setActive("personal");
		mkdirSync(join(agentDir, "sypi", "profiles"), { recursive: true });
		writeFileSync(join(agentDir, "sypi", "profiles", "personal.json"), "not json");
		expect(readExtensionGate(cwd, agentDir).allows(extPath("sypi-web"))).toBe(true);

		writeProfile("personal", { extensions: { disabled: "sypi-web" } });
		expect(readExtensionGate(cwd, agentDir).allows(extPath("sypi-web"))).toBe(true);
		writeProfile("personal", { extensions: { disabled: [42] } });
		expect(readExtensionGate(cwd, agentDir).allows(extPath("sypi-web"))).toBe(true);
	});

	it("never gates the profile editor itself", () => {
		writeProfile("personal", { extensions: { enabled: [] } });
		const gate = readExtensionGate(cwd, agentDir);
		expect(gate.allows(extPath("sypi-profile"))).toBe(true);
		expect(gate.allows(extPath("sypi-web"))).toBe(false);
	});

	it("ignores a pin the user never opted into by creating the override dir", () => {
		setActive("personal");
		writeProfile("personal", {});
		writeProfile("pinned", { extensions: { disabled: ["sypi-web"] } });
		expect(readExtensionGate(cwd, agentDir).allows(extPath("sypi-web"))).toBe(true);
	});
});

describe("resolve() applies the profile gate before import", () => {
	function installExtension(name: string): string {
		const dir = join(agentDir, "extensions", name);
		mkdirSync(dir, { recursive: true });
		const path = join(dir, "index.ts");
		writeFileSync(path, "export default function () {}\n");
		return path;
	}

	async function resolveExtensions(): Promise<Map<string, boolean>> {
		const manager = new DefaultPackageManager({
			cwd,
			agentDir,
			settingsManager: SettingsManager.create(cwd, agentDir),
		});
		const resolved = await manager.resolve();
		return new Map(resolved.extensions.map((r) => [r.path, r.enabled]));
	}

	it("marks a profile-disabled extension not enabled and leaves the rest alone", async () => {
		const web = installExtension("sypi-web");
		const mcp = installExtension("sypi-mcp");
		writeProfile("personal", { extensions: { disabled: ["sypi-web"] } });

		const enabled = await resolveExtensions();

		expect(enabled.get(web)).toBe(false);
		expect(enabled.get(mcp)).toBe(true);
	});

	it("enables everything when no profile gate applies", async () => {
		const web = installExtension("sypi-web");

		const enabled = await resolveExtensions();

		expect(enabled.get(web)).toBe(true);
	});
});
