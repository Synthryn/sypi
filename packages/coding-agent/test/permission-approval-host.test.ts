import { describe, expect, it } from "vitest";
import { ToolAuthority } from "../src/core/tool-authority.ts";
import type { PermissionApprovalHost } from "../src/core/permission-approval-host.ts";

describe("permission approval host binding", () => {
	it("keeps host private to one authority instance", () => {
		const host: PermissionApprovalHost = { operate: async () => ({ op: "clearLedger" }) };
		const bound = new ToolAuthority();
		const other = new ToolAuthority();
		bound.bindPermissionApprovalHost(host);
		expect(bound.permissionApprovalHost()).toBe(host);
		expect(other.permissionApprovalHost()).toBeUndefined();
	});
});
