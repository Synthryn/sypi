import type { PluginHostJson } from "@synthryn/sypi/sdk/host";
import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import { settingsOf } from "./config.ts";
import { failure, type Outcome } from "./outcome.ts";
import type { Host } from "./host.ts";
import { instructionText, RULES } from "./instructions.ts";
import { runSandboxed } from "./sandbox.ts";

/** Shapes an outcome as the tool's declared output: fixed keys, bounded lists. */
export function toOutput(outcome: Outcome): PluginHostJson {
  return {
    ok: outcome.ok,
    result: outcome.result,
    diagnostics: outcome.diagnostics.slice(0, 8).map((d) => ({
      ...d,
      message: d.message.slice(0, 1000),
      hint: d.hint?.slice(0, 600) ?? null,
    })),
    logs: outcome.logs.slice(0, 50),
    calls: outcome.calls.slice(0, 128).map((call) => ({
      tool: call.tool.slice(0, 128),
      status: call.status,
      ms: Math.min(call.ms, 86_400_000),
    })),
  };
}

export class CodeMode {
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
  }

  /** `codemode.run`: one program against the tools of this run. Every outcome, failures included, is the tool's result. */
  async run(occurrenceId: string, input: unknown, signal: AbortSignal): Promise<PluginHostJson> {
    const code =
      typeof input === "object" && input !== null ? (input as { code?: unknown }).code : undefined;
    if (typeof code !== "string")
      return toOutput(failure("invalid-input", "`code` must be a string"));
    const settings = settingsOf(await this.host.configuration(occurrenceId));
    const catalog = await this.host.catalog(occurrenceId);
    if (!catalog)
      return toOutput(
        failure("execution-failure", "The tools of this run are not available to programs"),
      );
    const outcome = await runSandboxed({
      code,
      tools: catalog.tools,
      timeoutMs: settings.timeoutSeconds * 1000,
      maxToolCalls: settings.maxToolCalls,
      maxOutputBytes: settings.maxOutputBytes,
      concurrency: settings.concurrency,
      signal,
      callTool: (name, args) => this.host.nested(occurrenceId, name, JSON.stringify(args), signal),
    });
    return toOutput(outcome);
  }

  /** `model.before_request`: the rules and the budgeted catalog join the instructions while the tool is part of the run. */
  async instructions(occurrenceId: string, input: PluginTransformInput): Promise<PluginHostJson> {
    if (
      input.phase !== "model.before_request" ||
      input.instructions.some((line) => line.startsWith(RULES))
    )
      return { status: "unchanged" };
    const catalog = await this.host.catalog(occurrenceId);
    if (!catalog?.selected || input.instructions.length >= 128) return { status: "unchanged" };
    const settings = settingsOf(await this.host.configuration(occurrenceId));
    return {
      status: "replaced",
      value: {
        instructions: [...input.instructions, instructionText(catalog.tools, settings.catalogSize)],
      },
    };
  }
}
