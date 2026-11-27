import type { PluginHookTool, PluginTransformInput } from "sypi/sdk/hooks";
import type { PluginHostScope } from "sypi/sdk/host";
import { risky, type Settings } from "./config.ts";
import type { Recorder } from "./summary.ts";

export type Outcome =
  | { readonly status: "unchanged" }
  | { readonly status: "refused"; readonly reason: "policy"; readonly message: string }
  | { readonly status: "replaced"; readonly value: { readonly instructions: readonly string[] } };

/** The session's auto switch and settings, resolved by the caller (cached; failures mean off). */
export type Control = (
  occurrenceId: string,
  scope: PluginHostScope,
) => Promise<{ readonly auto: boolean; readonly config: Settings }>;

const UNCHANGED: Outcome = { status: "unchanged" };

/** One line naming a tool call the way the risky patterns and the advisor's summary read it. */
export function labelOf(tool: PluginHookTool): string {
  switch (tool.kind) {
    case "command":
      return `command ${[tool.executable, ...tool.argv].join(" ")}`;
    case "read":
      return `read ${tool.path}`;
    case "search":
      return `search ${tool.path} ${tool.query}`;
    case "workspace-search":
      return `search workspace ${tool.input.query}`;
    case "edit":
      return `edit ${tool.path}`;
    case "write":
      return `write ${tool.path}`;
    case "skill-resource":
      return `skill ${tool.skillId}/${tool.path}`;
    case "mcp-tool":
      return `${tool.source} tool ${tool.alias}`;
  }
}

const ASK = "Call the advisor.consult tool with your question and plan";

/**
 * The three request hooks. They never fail a request: anything unexpected leaves it unchanged. Only
 * in auto mode do they act, and then only by holding one risky call or adding one short instruction.
 */
export class Hooks {
  constructor(
    private readonly recorder: Recorder,
    private readonly control: Control,
  ) {}

  async handle(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    try {
      const { scope } = input;
      if (input.phase === "message.before_request") {
        this.recorder.messages(
          scope.sessionId,
          input.messages.map(({ role, text }) => ({ role, text })),
        );
        return UNCHANGED;
      }
      if (input.phase === "tool.before_effect") {
        const label = labelOf(input.tool);
        this.recorder.tool(scope.sessionId, scope.runId, label);
        const { auto, config } = await this.control(occurrenceId, scope);
        return auto ? this.watch(scope, label, config) : UNCHANGED;
      }
      const run = this.recorder.run(scope.sessionId, scope.runId);
      if (run.nudge === undefined || input.instructions.length >= 128) return UNCHANGED;
      const { auto } = await this.control(occurrenceId, scope);
      const nudge = run.nudge;
      run.nudge = undefined;
      return auto
        ? { status: "replaced", value: { instructions: [...input.instructions, nudge] } }
        : UNCHANGED;
    } catch {
      return UNCHANGED;
    }
  }

  private watch(scope: PluginHostScope, label: string, config: Settings): Outcome {
    const run = this.recorder.run(scope.sessionId, scope.runId);
    const room = run.consults < config.maxConsultsPerTurn;
    if (config.riskyEdits !== "off" && room && run.consults === 0 && risky(config, label)) {
      if (config.riskyEdits === "hold" && run.held === undefined) {
        run.held = label;
        run.nudge = `Advisor (auto mode): the call "${label.slice(0, 160)}" was held because it looks risky and the advisor has not reviewed this turn. ${ASK} now, weigh the advice, then retry the call or change course.`;
        return {
          status: "refused",
          reason: "policy",
          message: `held a risky call until the advisor reviews this turn: ${label.slice(0, 160)}`,
        };
      }
      run.nudge ??= `Advisor (auto mode): "${label.slice(0, 160)}" looks risky. ${ASK} before you make it.`;
    } else if (room && run.sinceConsult >= config.autoAfterToolCalls) {
      run.nudge ??= `Advisor (auto mode): ${run.sinceConsult} tool calls have run without a second opinion. ${ASK} before you continue.`;
    }
    return UNCHANGED;
  }
}
