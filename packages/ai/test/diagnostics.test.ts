import { describe, expect, it } from "vitest";
import {
	createProviderDiagnostic,
	MAX_PROVIDER_DIAGNOSTIC_BYTES,
	MAX_PROVIDER_DIAGNOSTIC_WORK_UNITS,
} from "../src/utils/diagnostics.ts";

describe("provider diagnostic contract", () => {
	it("uses closed stable provider-prefixed errors", () => {
		expect(createProviderDiagnostic("response", { status: 401 })).toEqual({
			code: "provider.response_failed",
			message: "provider: response failed",
			status: 401,
		});
		expect(createProviderDiagnostic("token=secret")).toEqual({
			code: "provider.unknown_failed",
			message: "provider: request failed",
		});
	});

	it("does not expose prompt, content, project, file, or secret values", () => {
		const diagnostic = createProviderDiagnostic("transport", {
			status: 503,
			prompt: "private prompt",
			content: "private content",
			project: "/private/project",
			file: "/private/file",
			secret: "private token",
		});

		const serialized = JSON.stringify(diagnostic);
		expect(serialized).not.toContain("private");
		expect(diagnostic).toEqual({
			code: "provider.transport_failed",
			message: "provider: transport failed",
			status: 503,
		});
	});

	it("caps byte and work metadata deterministically", () => {
		expect(
			createProviderDiagnostic("protocol", {
				bytes: Number.MAX_SAFE_INTEGER,
				workUnits: Number.MAX_SAFE_INTEGER,
			}),
		).toEqual({
			code: "provider.protocol_failed",
			message: "provider: protocol failed",
			bytes: MAX_PROVIDER_DIAGNOSTIC_BYTES,
			workUnits: MAX_PROVIDER_DIAGNOSTIC_WORK_UNITS,
		});
	});
});
