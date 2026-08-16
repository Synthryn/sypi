import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { parseGateOutput } from "@synthryn/sypi-coding-agent/extension-api";
import { commandKind } from "./ledger.js";
import { pickNewFindings, renderFinding } from "./diagnostics.js";
import { absPath, tail } from "./runtime-helpers.js";
import { classifyTestFailure } from "./testsignal.js";
/** Soft note for a gate command that could not be spawned; never a block. */
export function toolingNote(run) {
  const label = run.commands.at(-1)?.label ?? "the gate command";
  return `verify: \`${label}\` could not be spawned (exit 127) — tooling absent, gate skipped. Not a gate failure; install the tool (or fix PATH) to re-enable verification.`;
}
/** Render a gate failure as findings (preferred) or an output tail. */
export function failureDetail(run) {
  if (run.findings.length > 0) {
    return run.findings
      .slice(0, 8)
      .map((f) =>
        `  ${f.file ?? "?"}:${f.line ?? "?"}  ${f.severity} ${f.ruleId ?? ""} ${f.message}`.replace(
          /\s+$/,
          "",
        ),
      )
      .join("\n");
  }
  return tail(run.output, 1200);
}
/** Run each discovered command in order, stopping at the first real failure. */
export async function runGate(gate, cwd, timeoutMs, runCommand) {
  const commands = [];
  const outputs = [];
  const brokenTests = [];
  let exitCode = 0;
  let toolingAbsent = false;
  for (const cmd of gate.commands) {
    const kind = commandKind(cmd.label) ?? "check";
    const result = await runCommand(cmd.command, cmd.args, cwd, timeoutMs);
    outputs.push(result.output);
    if (result.exitCode === 0) {
      commands.push({ label: cmd.label, exitCode: 0, kind });
      continue;
    }
    if (result.exitCode === 127) {
      commands.push({ label: cmd.label, exitCode: 127, kind });
      exitCode = 127;
      toolingAbsent = true;
      break;
    }
    if (kind === "test") {
      const classification = classifyTestFailure(result.output);
      if (classification === "broken-harness" || classification === "no-tests") {
        brokenTests.push({ label: cmd.label, classification });
        continue;
      }
    }
    commands.push({ label: cmd.label, exitCode: result.exitCode, kind });
    exitCode = result.exitCode;
    break;
  }
  const output = outputs.join("\n");
  return {
    commands,
    exitCode,
    output,
    toolingAbsent,
    brokenTests,
    findings: parseGateOutput(output, { cwd, exitCode }).findings,
  };
}
/** Record gate commands with a sub-repository label when appropriate. */
export function recordGate(ledger, run, root, sessionCwd) {
  if (run.toolingAbsent) return;
  const prefix = root === sessionCwd ? "" : `${relative(sessionCwd, root) || root}: `;
  for (const command of run.commands) {
    ledger.recordGateRun(`${prefix}${command.label}`, command.exitCode, command.kind);
  }
}
/** Render diagnostics new since the prior read or edit for each changed file. */
export async function diagnoseChanged(files, cwd, projectTrusted, diagnostics, knownByFile) {
  const blocks = [];
  for (const file of files) {
    const findings = await diagnostics(file, cwd, projectTrusted);
    if (findings === undefined || findings.length === 0) continue;
    const key = absPath(file, cwd);
    const known = knownByFile.get(key) ?? new Set();
    const fresh = pickNewFindings(findings, known);
    knownByFile.set(key, known);
    if (fresh.length === 0) continue;
    let source = "";
    try {
      source = readFileSync(absPath(file, cwd), "utf8");
    } catch {
      // File unreadable (deleted, permissions): render header-only.
    }
    for (const finding of fresh) blocks.push(renderFinding(source, finding));
  }
  if (blocks.length === 0) return undefined;
  return `diagnostics after your edit (${blocks.length} new):\n${blocks.join("\n\n")}`;
}
/** Seed the finding fingerprints observed before an edit, avoiding stale diagnostics. */
export async function seedBaseline(file, cwd, projectTrusted, diagnostics, knownByFile) {
  const findings = await diagnostics(file, cwd, projectTrusted);
  if (findings === undefined) return;
  knownByFile.set(absPath(file, cwd), new Set(findings.map((finding) => finding.fingerprint)));
}
