/**
 * jardopi-verify/receipt — assemble a compact verification receipt from the
 * ledger. Proof, not prose: the exact commands that ran with their exit codes,
 * and the files that changed. No LLM, no narration — the receipt is the same
 * whether the model told the truth or not.
 */
import type { ReceiptData } from "./ledger.ts";

/** Cap on files listed before collapsing the tail into a count. */
const MAX_FILES = 20;

function commandLine(label: string, exitCode: number | null): string {
  if (exitCode === null) return `  ? ${label}  (exit unknown)`;
  const mark = exitCode === 0 ? "ok" : "FAIL";
  return `  ${mark} ${label}  (exit ${exitCode})`;
}

/**
 * Render the receipt. With no recorded commands and no changed files it returns
 * a single explicit line — an empty ledger is itself proof that nothing ran.
 */
export function buildReceipt(data: ReceiptData): string {
  const { commands, filesChanged } = data;
  if (commands.length === 0 && filesChanged.length === 0) {
    return "verification receipt: no verification commands ran and no files changed this session";
  }

  const lines: string[] = ["verification receipt"];

  if (commands.length === 0) {
    lines.push("commands: none run");
  } else {
    lines.push("commands:");
    for (const command of commands) lines.push(commandLine(command.label, command.exitCode));
  }

  if (filesChanged.length === 0) {
    lines.push("files changed: none");
  } else {
    lines.push(`files changed (${filesChanged.length}):`);
    for (const file of filesChanged.slice(0, MAX_FILES)) lines.push(`  ${file}`);
    if (filesChanged.length > MAX_FILES) {
      lines.push(`  …${filesChanged.length - MAX_FILES} more`);
    }
  }

  return lines.join("\n");
}
