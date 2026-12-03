import type {
  PrivateRuntimeApproval,
  PrivateRuntimeCommandApproval,
} from "../../../../packages/runtime/src/service/application/types.ts";
import { commandPieces } from "../../../../packages/runtime/src/commands/compound-command.ts";
import { criticalCommandReason } from "../../../../packages/runtime/src/commands/critical-command.ts";
import type { ApprovalDetail, ApprovalPattern } from "../state/entities.ts";

/** What a file approval asks for, in the words the approval dock shows; the change comes from the runtime. */
export function describeApproval(approval: PrivateRuntimeApproval): ApprovalDetail {
  return {
    tool: approval.operation ?? "file",
    arguments: [
      `path: ${approval.path}`,
      ...(approval.operation === undefined ? [] : [`operation: ${approval.operation}`]),
      // A read changes nothing; only a change has replacement text worth stating.
      ...(approval.operation === "read"
        ? []
        : [`replacement: ${approval.replacement.length} characters`]),
    ].join("\n"),
    scope: approval.resourcePath,
    ...(approval.preview === undefined ? {} : { diff: approval.preview }),
  };
}

/** What a command approval asks for, in the words the approval dock shows. */
export function describeCommandApproval(
  approval: PrivateRuntimeCommandApproval,
  patterns: readonly ApprovalPattern[] = [],
): ApprovalDetail {
  const { executable, argv, cwd } = approval.action;
  const args = Array.isArray(argv) ? argv.map(String) : [];
  const line = [executable, ...args].map(String).join(" ");
  // The runtime asks a person about a critical command whatever the mode or a remembered grant says.
  const critical = criticalCommandReason(commandPieces(String(executable), args));
  const base = {
    tool: "command",
    arguments: [`command: ${line}`, `directory: ${String(cwd)}`].join("\n"),
    scope: "this exact command",
  };
  if (critical !== undefined) return { ...base, everyCall: true, critical };
  return { ...base, session: true, ...(patterns.length > 0 ? { patterns } : {}) };
}

/** The descriptions of the file and command approvals the runtime had read at the last look. */
export function openApprovalDetails(
  file: PrivateRuntimeApproval | undefined,
  command: PrivateRuntimeCommandApproval | undefined,
  patterns: ReadonlyMap<string, readonly ApprovalPattern[]>,
): Record<string, ApprovalDetail> {
  return {
    ...(file === undefined ? {} : { [file.approvalId]: describeApproval(file) }),
    ...(command === undefined
      ? {}
      : {
          [command.approvalId]: describeCommandApproval(command, patterns.get(command.approvalId)),
        }),
  };
}
