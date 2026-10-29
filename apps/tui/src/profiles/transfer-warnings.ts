import type { ProfileTransferWarning } from "../../../../packages/runtime/src/profiles/import-export.ts";

const WARNING_TEXT: Readonly<Record<ProfileTransferWarning, string>> = {
  "missing-follow-source":
    "A followed profile is unavailable. The portable copy uses the resolved fallback settings.",
  "auth-bindings-unbound":
    "Provider and account bindings are not copied. Choose them separately after import.",
  "unsafe-instructions-omitted":
    "Instructions were omitted because they contain a known secret or private path. The exported instruction text is empty.",
  "skills-unbound":
    "Skills need rebinding after import; selected names do not install or enable Skills.",
  "plugin-mcp-dependencies-unsupported":
    "Plugin and MCP dependencies are not included in the portable profile. Review and configure them separately.",
  "permissions-and-authority-omitted":
    "Permissions and approval authority are not copied. Review and grant permissions separately.",
};

export function profileTransferWarningText(warning: ProfileTransferWarning): string {
  return WARNING_TEXT[warning];
}
