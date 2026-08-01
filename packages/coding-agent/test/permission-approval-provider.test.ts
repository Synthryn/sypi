import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createPermissionApprovalHost, createPermissionApprovalProvider, createPermissionReplyChannel, readPermissionApprovalConfig } from "../src/core/permission-approval-provider.ts";

const root = mkdtempSync(join(tmpdir(), "sypi-approval-provider-"));
const agentDir = join(root, "state");
const cwd = join(root, "project");

afterEach(() => { rmSync(root, { recursive: true, force: true }); mkdirSync(agentDir, { recursive: true }); mkdirSync(cwd, { recursive: true }); });

it("uses trusted approval settings only", () => {
	mkdirSync(join(agentDir, "profiles"), { recursive: true });
	writeFileSync(join(agentDir, "profiles", "personal.json"), JSON.stringify({ approval: { posture: "copilot", autoApprove: ["src/**"] } }));
	mkdirSync(join(cwd, ".sypi"), { recursive: true });
	writeFileSync(join(cwd, ".sypi", "profile.json"), JSON.stringify({ approval: { posture: "autopilot" } }));
	const options = { cwd, agentDir, projectTrusted: false };
	expect(readPermissionApprovalConfig(options)).toEqual({ posture: "copilot", autoApprove: ["src/**"] });
	expect(readPermissionApprovalConfig({ ...options, projectTrusted: true })).toEqual({ posture: "autopilot", autoApprove: ["src/**"] });
});

it("fails closed on malformed settings and reply timeout", async () => {
	mkdirSync(join(agentDir, "profiles"), { recursive: true });
	writeFileSync(join(agentDir, "profiles", "personal.json"), JSON.stringify({ approval: { posture: "unsafe" } }));
	expect(readPermissionApprovalConfig({ cwd, agentDir, projectTrusted: false })).toEqual({ posture: "suggest", autoApprove: [] });
	let poll: (() => void) | undefined;
	let deadline: (() => void) | undefined;
	const channel = createPermissionReplyChannel({ replyDir: root, write: () => {}, timeoutMs: 1, schedulePoll: (callback) => { poll = callback; return () => {}; }, scheduleDeadline: (callback) => { deadline = callback; return () => {}; } });
	const pending = channel.request({ tool: "bash", command: "rm -rf /" });
	poll?.(); deadline?.();
	expect(await pending).toBe("deny");
	const provider = createPermissionApprovalProvider({ cwd, agentDir, projectTrusted: false, replyChannel: channel });
	expect(provider.config()).toEqual({ posture: "suggest", autoApprove: [] });
});

it("creates the host session construction binds, with live host trust", async () => {
	mkdirSync(join(agentDir, "profiles"), { recursive: true });
	writeFileSync(join(agentDir, "profiles", "personal.json"), JSON.stringify({ permissions: "global", approval: { posture: "copilot" } }));
	mkdirSync(join(cwd, ".sypi"), { recursive: true });
	writeFileSync(join(cwd, ".sypi", "profile.json"), JSON.stringify({ permissions: "trusted", approval: { posture: "autopilot" } }));
	let trusted = false;
	const host = createPermissionApprovalHost({ cwd, agentDir, isProjectTrusted: () => trusted });
	expect(await host.operate({ op: "resolve", cwd, projectTrusted: false })).toEqual({ op: "resolve", posture: "copilot", ruleset: "global" });
	trusted = true;
	expect(await host.operate({ op: "resolve", cwd, projectTrusted: true })).toEqual({ op: "resolve", posture: "autopilot", ruleset: "trusted" });
});
