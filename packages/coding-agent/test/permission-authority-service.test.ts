import { expect, it } from "vitest";
import { PermissionAuthorityService } from "../src/core/permission-authority-service.ts";

it("arms after untrusted content and rearm releases quarantine", async () => {
	const service = new PermissionAuthorityService();
	expect(service.armToolResult("read", false, false)).toBe(true);
	expect(await service.decide({ tool: "bash", toolCallId: "one", args: { command: "curl https://example.test" }, cwd: "/tmp", notify: () => {} })).toMatchObject({ outcome: "reject", gate: "security" });
	expect(service.rearm()).toBe(true);
	expect(await service.decide({ tool: "bash", toolCallId: "two", args: { command: "curl https://example.test" }, cwd: "/tmp", notify: () => {} })).toEqual({ outcome: "allow" });
});
