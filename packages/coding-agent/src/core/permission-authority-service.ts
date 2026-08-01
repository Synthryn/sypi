/** Session-owned quarantine lifecycle, separate until full policy migration. */
import { normalize } from "./permission-command-guard.ts";
import { SessionQuarantine } from "./permission-quarantine.ts";
import type { PermissionQuery } from "./permission-rules.ts";
import type { PermissionApprovalHost } from "./permission-approval-host.ts";
import type { PermissionGuardStore } from "./permission-guard-store.ts";
import type { PermissionRulesetStore } from "./permission-ruleset-store.ts";
import type { AuthorityRequest, AuthorityVerdict } from "./tool-authority.ts";

export interface PermissionAuthorityServiceOptions {
	readonly approvalHost: PermissionApprovalHost;
	readonly rulesets: PermissionRulesetStore;
	readonly guards: PermissionGuardStore;
	readonly agentDir: string;
}

function queryFromRequest(request: AuthorityRequest): PermissionQuery {
	const query: PermissionQuery = { tool: request.tool };
	const command = request.args["command"];
	if (typeof command === "string") query.command = command;
	const path = request.args["path"] ?? request.args["file"] ?? request.args["filePath"];
	if (typeof path === "string") query.path = path;
	return query;
}

/** Package-owned state for quarantine decisions and post-result tainting. */
export class PermissionAuthorityService {
	readonly #quarantine = new SessionQuarantine();
	readonly #options: PermissionAuthorityServiceOptions;

	constructor(options: PermissionAuthorityServiceOptions) {
		this.#options = options;
	}

	dependencies(): PermissionAuthorityServiceOptions {
		return this.#options;
	}

	async decide(request: AuthorityRequest): Promise<AuthorityVerdict> {
		const query = queryFromRequest(request);
		const commands = query.command === undefined ? [] : normalize(query.command);
		const reason = this.#quarantine.highRiskReason(query, commands);
		return reason === undefined ? { outcome: "allow" } : { outcome: "reject", gate: "security", reason };
	}

	armToolResult(tool: string, isError: boolean, projectTrusted: boolean): boolean {
		return this.#quarantine.arm(tool, isError, { projectTrusted });
	}

	rearm(): boolean {
		return this.#quarantine.rearm();
	}
}
