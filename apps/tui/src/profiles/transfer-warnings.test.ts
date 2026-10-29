import { expect, it } from "vitest";
import { PROFILE_TRANSFER_WARNINGS } from "../../../../packages/runtime/src/profiles/import-export.ts";
import { profileTransferWarningText } from "./transfer-warnings.ts";

it("explains every profile transfer warning before confirmation", () => {
  expect(PROFILE_TRANSFER_WARNINGS.map(profileTransferWarningText)).toEqual([
    "A followed profile is unavailable. The portable copy uses the resolved fallback settings.",
    "Provider and account bindings are not copied. Choose them separately after import.",
    "Instructions were omitted because they contain a known secret or private path. The exported instruction text is empty.",
    "Skills need rebinding after import; selected names do not install or enable Skills.",
    "Plugin and MCP dependencies are not included in the portable profile. Review and configure them separately.",
    "Permissions and approval authority are not copied. Review and grant permissions separately.",
  ]);
});
