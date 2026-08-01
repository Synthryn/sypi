import { describe, expect, it } from "vitest";
import { ToolAuthority, type AuthorityDecider } from "../src/core/tool-authority.ts";
import type { PermissionApprovalHost } from "../src/core/permission-approval-host.ts";
import { PermissionAuthorityService } from "../src/core/permission-authority-service.ts";
import { PermissionGuardStore } from "../src/core/permission-guard-store.ts";
import { PermissionRulesetStore } from "../src/core/permission-ruleset-store.ts";

describe("permission approval host binding", () => {
	it("keeps host private to one authority instance", () => {
		const host: PermissionApprovalHost = { operate: async () => ({ op: "clearLedger" }) };
		const bound = new ToolAuthority();
		const other = new ToolAuthority();
		bound.bindPermissionApprovalHost(host);
		expect(bound.permissionApprovalHost()).toBe(host);
		expect(other.permissionApprovalHost()).toBeUndefined();
		const service = new PermissionAuthorityService({ approvalHost: host, rulesets: new PermissionRulesetStore({ directory: () => "/tmp" }), guards: new PermissionGuardStore({ directory: () => "/tmp" }), agentDir: "/tmp" });
		bound.bindPermissionAuthorityService(service);
		expect(bound.permissionAuthorityService()).toBe(service);
		expect(other.permissionAuthorityService()).toBeUndefined();
		expect(service.dependencies().agentDir).toBe("/tmp");
	});

	it("scopes prompt and ledger clearing to live authority request", async () => {
		let prompted = 0;
		let decided = 0;
		const authority = new ToolAuthority();
		authority.registerDecider({
			name: "test",
			decide: async () => {
				decided += 1;
				return { outcome: "reject", gate: "security", reason: "denied" };
			},
		} satisfies AuthorityDecider);
		authority.bindPermissionApprovalHost({ operate: async () => ({ op: "clearLedger" }) });
		const request = {
			tool: "write",
			toolCallId: "one",
			args: {},
			cwd: "/tmp",
			prompt: async () => {
				prompted += 1;
				return "allow";
			},
			notify: () => {},
		};
		const host = authority.permissionApprovalHostFor(request);
		if (host === undefined) throw new Error("expected approval host");
		expect(await host.operate({ op: "prompt", title: "approve", query: { tool: "write" }, options: ["allow"] })).toEqual({ op: "prompt", choice: "allow" });
		expect(prompted).toBe(1);
		await authority.authorize(request);
		await authority.authorize({ ...request, toolCallId: "two" });
		expect(decided).toBe(1);
		expect(await host.operate({ op: "clearLedger", reason: "rule changed" })).toEqual({ op: "clearLedger" });
		await authority.authorize({ ...request, toolCallId: "three" });
		expect(decided).toBe(2);
	});
});
