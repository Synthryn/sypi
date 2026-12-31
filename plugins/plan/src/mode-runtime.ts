import type { PluginControllerOutput, PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import type { PluginHostMethodMap, PluginHostScope } from "@synthryn/sypi/sdk/host";
import {
  active,
  approve,
  approvedCard,
  cancel,
  card,
  enter,
  holds,
  instruction,
  label,
  ModeError,
  OFF,
  parsePlan,
  refusal,
  revise,
  submit,
  SUBMIT_REMINDER,
  type Mode,
} from "./mode.ts";
import type { Autosaver } from "./autosave.ts";
import type { ModeStore } from "./mode-store.ts";
import type { ModePanel } from "./mode-view.ts";

export type Outcome =
  | { readonly status: "unchanged" }
  | { readonly status: "refused"; readonly reason: "policy"; readonly message: string }
  | { readonly status: "replaced"; readonly value: { readonly instructions: readonly string[] } };

const UNCHANGED: Outcome = { status: "unchanged" };
const IDLE = "Plan mode is off.";
/** Later calls are refused all the same, only not listed. */
const MAX_HELD_BELOW = 20;
const HOLD_MESSAGE =
  "Plan mode holds edits until the plan is approved -- approve, revise or /plan off";

const STATUS: Record<Mode["phase"], string> = {
  off: IDLE,
  planning:
    "Plan mode is on. The agent can read and research; edits and commands are held until you approve a plan. Ask it to plan, or describe the task.",
  review:
    "The agent submitted a plan. Approve it to let work start, send it back with what should change, or cancel.",
  approved: "Plan approved. It is pinned in the agent's context and its steps seed the todo list.",
};

/**
 * The hooks that hold changes are guidance for the agent, not a sandbox: the host's own
 * permission checks and approvals apply to everything the agent does.
 */
export class PlanMode {
  /** Feedback typed in the panel before Revise is pressed, per session. */
  private readonly drafts = new Map<string, string>();
  /** The call refused in a session's run, explained on every later request of that run (a request's hook may run more than once). */
  private readonly held = new Map<string, { readonly runId: string; readonly call: string }>();
  /** Calls refused in the subagents of a session while its mode is active, for the panel and the plan. */
  private readonly heldBelow = new Map<string, readonly string[]>();
  /** Planning transitions already reminded to submit, per session: a reminder comes once per planning round. */
  private readonly reminded = new Map<string, number>();
  constructor(
    private readonly store: ModeStore,
    private readonly panel: ModePanel,
    private readonly autosaver?: Autosaver,
  ) {}

  /** Saves an approved plan when autosave is on; a save that fails is said in the panel, never thrown. */
  private async autosave(occurrenceId: string, scope: PluginHostScope, mode: Mode) {
    try {
      const saved = await this.autosaver?.save(occurrenceId, scope.sessionId, mode);
      if (saved !== undefined)
        await this.show(occurrenceId, scope, mode, `${STATUS[mode.phase]} Saved to ${saved}.`);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      await this.show(
        occurrenceId,
        scope,
        mode,
        `${STATUS[mode.phase]} Autosave failed: ${why.slice(0, 200)}`,
      );
    }
  }

  private async show(occurrenceId: string, scope: PluginHostScope, mode: Mode, status: string) {
    await this.panel.show(
      occurrenceId,
      scope,
      mode,
      status,
      this.drafts.get(scope.sessionId) ?? "",
      this.heldBelow.get(scope.sessionId) ?? [],
    );
    return { status, phase: mode.phase };
  }

  /** One transition, then the panel; a refused transition leaves the mode and says why in the panel. */
  private async move(occurrenceId: string, scope: PluginHostScope, change: (mode: Mode) => Mode) {
    try {
      const mode = await this.store.update(occurrenceId, scope.sessionId, change);
      this.drafts.delete(scope.sessionId);
      if (!active(mode)) {
        this.held.delete(scope.sessionId);
        this.heldBelow.delete(scope.sessionId);
      }
      const shown = await this.show(occurrenceId, scope, mode, STATUS[mode.phase]);
      await this.autosave(occurrenceId, scope, mode);
      return shown;
    } catch (error) {
      if (!(error instanceof ModeError)) throw error;
      const mode = await this.store.load(occurrenceId, scope.sessionId);
      return this.show(occurrenceId, scope, mode, error.message);
    }
  }

  async command(occurrenceId: string, scope: PluginHostScope, said: string) {
    const line = said.trim();
    const [word = ""] = line.split(/\s+/u);
    const rest = line.slice(word.length).trim();
    switch (word.toLowerCase()) {
      case "approve":
        // A typed word cannot tell whether the plan was read: the panel's button can.
        return this.move(occurrenceId, scope, (mode) => {
          approve(mode);
          throw new ModeError("Read the plan here, then press Approve in this panel.");
        });
      case "revise":
        return this.move(occurrenceId, scope, (mode) => revise(mode, rest));
      case "cancel":
      case "off":
        return this.move(occurrenceId, scope, cancel);
      case "status": {
        const mode = await this.store.load(occurrenceId, scope.sessionId);
        return this.show(occurrenceId, scope, mode, STATUS[mode.phase]);
      }
      default:
        return this.move(occurrenceId, scope, (mode) => enter(mode, line));
    }
  }

  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    const mode = await this.store.load(occurrenceId, scope.sessionId);
    if (nodeId === "feedback" && value.kind === "input") {
      this.drafts.set(scope.sessionId, value.text);
      return this.show(occurrenceId, scope, mode, STATUS[mode.phase]);
    }
    if (value.kind !== "press") throw new Error("Unsupported plan action");
    if (nodeId === "approve") return this.move(occurrenceId, scope, approve);
    if (nodeId === "cancel") return this.move(occurrenceId, scope, cancel);
    if (nodeId !== "revise") throw new Error("Unsupported plan action");
    const feedback = this.drafts.get(scope.sessionId) ?? "";
    return this.move(occurrenceId, scope, (current) => revise(current, feedback));
  }

  /** The agent's plan; one the mode cannot take comes back as a card saying why, so the agent reads it. */
  async submit(occurrenceId: string, scope: PluginHostScope, input: unknown) {
    try {
      const plan = parsePlan(input);
      const mode = await this.store.update(occurrenceId, scope.sessionId, (current) =>
        submit(current, plan),
      );
      this.held.delete(scope.sessionId);
      // No write here: the tool is declared read-only, so plans are saved on the user's approval.
      await this.show(occurrenceId, scope, mode, STATUS.review);
      if (!(await this.store.autoApprove(occurrenceId))) return card(plan);
      await this.move(occurrenceId, scope, approve);
      return approvedCard(plan);
    } catch (error) {
      if (error instanceof ModeError) return refusal(error.message);
      throw error;
    }
  }

  /**
   * `run.before_settle`: a turn that ends while the mode is planning, without a plan, is sent back
   * once per planning round to submit it or ask its question. Any failure lets the turn end.
   */
  async settle(
    occurrenceId: string,
    sessionId: string,
    depth: number,
  ): Promise<PluginControllerOutput> {
    try {
      const mode = await this.store.load(occurrenceId, sessionId);
      if (
        mode.phase !== "planning" ||
        depth > 0 ||
        this.reminded.get(sessionId) === mode.transition
      )
        return { decision: "settle" };
      this.reminded.set(sessionId, mode.transition);
      return {
        decision: "continue",
        instruction: SUBMIT_REMINDER,
        reason: "plan mode: no plan submitted",
      };
    } catch {
      return { decision: "settle" };
    }
  }

  /**
   * The request hooks. Only an active mode acts, by refusing one held call or adding the mode's
   * instruction. When the mode cannot be read the hold fails closed: the call is refused, because
   * running an edit while the user believes plan mode is on is worse than a refused call. The
   * advisory instruction phase degrades to a notice to the agent instead.
   */
  async hook(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    try {
      if (input.phase === "message.before_request") return UNCHANGED;
      // A child run has its own session; the mode is the one the person set on theirs.
      const child = input.phase === "tool.before_effect" && input.run.kind === "child";
      const sessionId = child ? input.run.rootSessionId : input.scope.sessionId;
      const mode = await this.store.load(occurrenceId, sessionId);
      if (input.phase === "tool.before_effect") {
        if (!holds(mode, input.tool)) return UNCHANGED;
        const call = label(input.tool);
        if (child) {
          const known = this.heldBelow.get(sessionId) ?? [];
          if (known.length < MAX_HELD_BELOW && !known.includes(call))
            this.heldBelow.set(sessionId, [...known, call]);
        } else this.held.set(sessionId, { runId: input.scope.runId, call });
        return { status: "refused", reason: "policy", message: HOLD_MESSAGE };
      }
      const refused = this.held.get(sessionId);
      const text = instruction(
        mode,
        refused?.runId === input.scope.runId ? refused.call : undefined,
        this.heldBelow.get(sessionId),
      );
      return text === undefined || input.instructions.length >= 128
        ? UNCHANGED
        : { status: "replaced", value: { instructions: [...input.instructions, text] } };
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      if (input.phase === "tool.before_effect")
        return !holds(enter(OFF), input.tool)
          ? UNCHANGED
          : {
              status: "refused",
              reason: "policy",
              message: `Plan mode could not be read (${why.slice(0, 120)}), so this call is held`,
            };
      if (input.phase === "model.before_request" && input.instructions.length < 128)
        return {
          status: "replaced",
          value: {
            instructions: [
              ...input.instructions,
              `Plan mode could not be read (${why.slice(0, 120)}). Its state is unknown: ask the user before editing or running commands.`,
            ],
          },
        };
      return UNCHANGED;
    }
  }
}
