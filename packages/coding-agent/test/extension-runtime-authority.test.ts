import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { createEventBus } from "../src/core/event-bus.ts";
import { createExtensionRuntime, loadExtensionFromFactory } from "../src/core/extensions/loader.ts";
import type { ExtensionFactory } from "../src/core/extensions/types.ts";
import {
	type AuthorityRequest,
	registerAuthorityDecider,
	resetToolAuthority,
} from "../src/core/tool-authority.ts";

describe("extension runtime authority", () => {
	let tempDir: string;
	let priorAgentDir: string | undefined;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sypi-extension-authority-"));
		priorAgentDir = process.env[ENV_AGENT_DIR];
		process.env[ENV_AGENT_DIR] = tempDir;
		resetToolAuthority();
	});

	afterEach(() => {
		resetToolAuthority();
		if (priorAgentDir === undefined) delete process.env[ENV_AGENT_DIR];
		else process.env[ENV_AGENT_DIR] = priorAgentDir;
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	function request(): AuthorityRequest {
		return {
			tool: "bash",
			toolCallId: "call-1",
			args: { command: "pwd" },
			cwd: tempDir,
			notify: () => {},
		};
	}

	it("isolates authority registered by parallel extension factories", async () => {
		const rejectingRuntime = createExtensionRuntime();
		const allowingRuntime = createExtensionRuntime();
		const rejectingFactory: ExtensionFactory = async () => {
			await Promise.resolve();
			registerAuthorityDecider({
				name: "runtime-policy",
				decide: async () => ({ outcome: "reject", gate: "security", reason: "blocked here" }),
			});
		};
		const allowingFactory: ExtensionFactory = async () => {
			await Promise.resolve();
			registerAuthorityDecider({
				name: "runtime-policy",
				decide: async () => ({ outcome: "allow" }),
			});
		};

		await Promise.all([
			loadExtensionFromFactory(rejectingFactory, tempDir, createEventBus(), rejectingRuntime, "<rejecting>"),
			loadExtensionFromFactory(allowingFactory, tempDir, createEventBus(), allowingRuntime, "<allowing>"),
		]);

		expect(rejectingRuntime.toolAuthority).not.toBe(allowingRuntime.toolAuthority);
		expect(await rejectingRuntime.toolAuthority.authorize(request())).toEqual({
			authorized: false,
			reason: "blocked here",
		});
		expect(await allowingRuntime.toolAuthority.authorize(request())).toEqual({ authorized: true });
	});
});
