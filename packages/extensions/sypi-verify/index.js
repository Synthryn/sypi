import { dirname, isAbsolute, join, relative } from "node:path";
import {
  discoverGate,
  findGateRoot,
  genericToolCard,
  parseGateOutput,
  toolCardRenderers,
} from "@synthryn/sypi-coding-agent/extension-api";
import { Type } from "typebox";

export const VERIFY_STATE_ENTRY = "sypi.verify.state.v2";
const LEGACY_BASELINE_ENTRY = "sypi.verify.baseline";
const CAPABILITY_TYPE = "sypi.verify.capability";
const RECEIPT_TYPE = "sypi.verify.receipt";
const CITATION_TYPE = "sypi.verify.citation";

const PARAMETERS = Type.Object({
  op: Type.Union([Type.Literal("status"), Type.Literal("receipt")]),
});

function record(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}

function strings(value) {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string")
    ? value
    : undefined;
}

export function readVerifyConfig(ctx) {
  const raw = record(ctx.readScopedSettings("verify")) ?? {};
  const gate = record(raw.gate);
  const command =
    typeof gate?.command === "string" && gate.command.trim() !== "" ? gate.command : undefined;
  const args = strings(gate?.args) ?? [];
  return {
    doneGate: raw.doneGate !== false,
    receipt: raw.receipt !== false,
    citations: raw.citations !== false,
    diagnosticsOnEdit: raw.diagnosticsOnEdit === true,
    gate: command === undefined ? undefined : { command, args },
  };
}

function changedFiles(event) {
  if (event.toolName === "edit" || event.toolName === "write") {
    return typeof event.input.path === "string" ? [event.input.path] : [];
  }
  if (event.toolName === "ast_edit" && event.input.op === "apply") {
    return strings(event.input.paths) ?? [];
  }
  if (event.toolName === "apply_patch") {
    const changes = record(event.details)?.changes;
    if (!Array.isArray(changes)) return [];
    return changes.flatMap((change) => {
      const path = record(change)?.path;
      return typeof path === "string" ? [path] : [];
    });
  }
  return [];
}

function commandKind(command) {
  const lower = command.toLowerCase();
  if (/\b(test|vitest|jest|pytest)\b/.test(lower)) return "test";
  if (/\b(typecheck|tsc)\b/.test(lower)) return "typecheck";
  if (/\b(lint|oxlint|eslint)\b/.test(lower)) return "lint";
  if (/\b(check|build)\b/.test(lower)) return "check";
  return undefined;
}

function claimsSuccess(message) {
  const content = record(message)?.content;
  const text = typeof content === "string" ? content : "";
  return /\b(done|complete|completed|fixed|ship(?:ped)?)\b/i.test(text);
}

function receipt(commands, files) {
  const lines = ["verification receipt"];
  lines.push(commands.length === 0 ? "commands: none run" : "commands:");
  for (const command of commands)
    lines.push(
      `  ${command.exitCode === 0 ? "ok" : "FAIL"} ${command.label} (exit ${command.exitCode})`,
    );
  lines.push(files.length === 0 ? "files changed: none" : `files changed: ${files.join(", ")}`);
  return lines.join("\n");
}

function citationNudge(message, files) {
  const content = record(message)?.content;
  if (typeof content !== "string") return undefined;
  const cited = [...content.matchAll(/(?:^|\s)([\w./-]+\.(?:ts|tsx|js|json|md)):(\d+)/g)].map(
    (match) => match[1],
  );
  const stale = cited.filter((path) => path !== undefined && !files.includes(path));
  return stale.length === 0
    ? undefined
    : `verification: cited file(s) were not changed this session: ${stale.join(", ")}`;
}

function sessionEntries(ctx) {
  const entries = ctx.sessionManager.getEntries();
  return Array.isArray(entries) ? entries : [];
}

function gateCommands(gate) {
  return gate.found ? gate.commands : [];
}

function defaultGate(ctx, discover) {
  return discover(ctx.cwd);
}

function diagnosticGate(file, cwd, discover) {
  if (!/\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/u.test(file)) return undefined;
  const absolute = isAbsolute(file) ? file : join(cwd, file);
  const root = findGateRoot(dirname(absolute), cwd) ?? cwd;
  const gate = discover(root);
  const command = gateCommands(gate).find((candidate) =>
    /typecheck|tsc|check/iu.test(candidate.label),
  );
  return command === undefined
    ? undefined
    : { command, root, relativeFile: relative(root, absolute) };
}

function formatFindings(findings) {
  return findings
    .slice(0, 8)
    .map(
      (finding) =>
        `${finding.file ?? "?"}:${finding.line ?? "?"} ${finding.severity} ${finding.message}`,
    )
    .join("\n");
}

export function registerVerify(pi, deps = {}) {
  const runCommand =
    deps.runCommand ??
    (async (command, args, cwd, timeoutMs) => {
      const result = await pi.exec(command, args, { cwd, timeout: timeoutMs });
      return { exitCode: result.code, output: `${result.stdout}\n${result.stderr}`.trim() };
    });
  const files = new Set();
  const commands = [];
  const discover = deps.discover ?? discoverGate;
  let dirty = false;
  let migrated = false;

  pi.registerTool({
    ...toolCardRenderers("verify", genericToolCard()),
    name: "verify",
    label: "Verify",
    description: "Show the optional verification receipt or capability status.",
    parameters: PARAMETERS,
    async execute(_id, params) {
      if (params.op === "receipt")
        return {
          content: [{ type: "text", text: receipt(commands, [...files]) }],
          details: undefined,
        };
      return {
        content: [
          {
            type: "text",
            text: "verification: discovered-gate execution is available on completion; configure verify.gate to run a trusted explicit command",
          },
        ],
        details: undefined,
      };
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    if (migrated) return;
    migrated = true;
    const legacy = sessionEntries(ctx).filter(
      (entry) => record(entry)?.customType === LEGACY_BASELINE_ENTRY,
    );
    if (legacy.length > 0)
      pi.appendEntry(VERIFY_STATE_ENTRY, { migrated: true, baselineCount: legacy.length });
  });

  pi.on("tool_result", async (event, ctx) => {
    if (event.toolName === "bash") {
      const command = typeof event.input.command === "string" ? event.input.command : undefined;
      const exitCode = record(event.details)?.exitCode;
      if (
        command !== undefined &&
        typeof exitCode === "number" &&
        commandKind(command) !== undefined
      )
        commands.push({ label: command, exitCode });
      return undefined;
    }
    if (event.isError) return undefined;
    const changed = changedFiles(event);
    if (changed.length === 0) return undefined;
    for (const file of changed) files.add(file);
    dirty = true;
    if (!readVerifyConfig(ctx).diagnosticsOnEdit) return undefined;
    const diagnostic = diagnosticGate(changed[0] ?? "", ctx.cwd, discover);
    if (diagnostic === undefined) return undefined;
    const result = await runCommand(
      diagnostic.command.command,
      diagnostic.command.args,
      diagnostic.root,
      120_000,
    );
    const findings = parseGateOutput(result.output, {
      cwd: diagnostic.root,
      exitCode: result.exitCode,
    }).findings.filter((finding) => finding.file === diagnostic.relativeFile);
    if (findings.length === 0) return undefined;
    return {
      content: [
        ...event.content,
        {
          type: "text",
          text: `verification diagnostics:\n${formatFindings(findings)}`,
        },
      ],
    };
  });

  pi.on("turn_end", async (event, ctx) => {
    if (!dirty || !claimsSuccess(event.message)) return;
    const config = readVerifyConfig(ctx);
    if (config.citations) {
      const note = citationNudge(event.message, [...files]);
      if (note !== undefined)
        pi.sendMessage({ customType: CITATION_TYPE, content: note, display: true });
    }
    if (config.doneGate) {
      const configuredGate = config.gate;
      const gate = configuredGate === undefined ? defaultGate(ctx, discover) : undefined;
      const commandsToRun =
        configuredGate === undefined
          ? gateCommands(gate ?? { found: false, commands: [] })
          : [{ command: configuredGate.command, args: configuredGate.args }];
      if (commandsToRun.length === 0) {
        pi.sendMessage({
          customType: CAPABILITY_TYPE,
          content: `verification: ${gate?.reason ?? "no configured gate"}; set verify.gate.command and verify.gate.args to run an explicit trusted gate`,
          display: true,
        });
      } else {
        for (const command of commandsToRun) {
          const result = await runCommand(command.command, command.args, ctx.cwd, 120_000);
          commands.push({
            label: `${command.command} ${command.args.join(" ")}`.trim(),
            exitCode: result.exitCode,
          });
          if (result.exitCode !== 0) {
            pi.sendMessage(
              {
                customType: CAPABILITY_TYPE,
                content: `verification: ${configuredGate === undefined ? "discovered" : "configured"} gate failed (exit ${result.exitCode})\n${result.output}`,
                display: true,
              },
              { triggerTurn: true },
            );
            return;
          }
        }
      }
    }
    if (config.receipt)
      pi.sendMessage({
        customType: RECEIPT_TYPE,
        content: receipt(commands, [...files]),
        display: true,
      });
    dirty = false;
  });
}

export default function verify(pi) {
  registerVerify(pi);
}
