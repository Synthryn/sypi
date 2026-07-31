import { describe, expect, it } from "vitest";
import {
	EXTENSION_API_VERSION,
	parseSypiPackageManifest,
	type SypiExtensionManifest,
} from "../src/extension-api.ts";

describe("extension api sdk", () => {
	it("exposes the owned manifest parser and discriminated extension metadata", () => {
		const result = parseSypiPackageManifest(
			JSON.stringify({
				sypi: { extensionApi: `>=${EXTENSION_API_VERSION}`, extensions: ["index.ts"] },
			}),
		);

		expect(result.status).toBe("valid");
		if (result.status !== "valid" || result.manifest.kind !== "extension") {
			throw new Error("expected a valid extension manifest");
		}
		const manifest: SypiExtensionManifest = result.manifest;
		expect(manifest.extensions).toEqual(["index.ts"]);
	});
});
