/** Cap on files listed before collapsing the tail into a count. */
const MAX_FILES = 20;
function commandLine(label, exitCode) {
  if (exitCode === null) return `  ? ${label}  (exit unknown)`;
  const mark = exitCode === 0 ? "ok" : "FAIL";
  return `  ${mark} ${label}  (exit ${exitCode})`;
}
/**
 * Render the receipt. With no recorded commands and no changed files it returns
 * a single explicit line: an empty ledger is itself proof that nothing ran.
 */
export function buildReceipt(data) {
  const { commands, filesChanged } = data;
  if (commands.length === 0 && filesChanged.length === 0) {
    return "verification receipt: no verification commands ran and no files changed this session";
  }
  const lines = ["verification receipt"];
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
