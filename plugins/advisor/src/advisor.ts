import {
  expectChildRoles,
  expectChildSnapshot,
  toHostJson,
  type PluginHostJson,
  type PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { DEFAULTS, tokens, type Settings } from "./config.ts";
import { workingTreeDiff } from "./diff.ts";
import type { Control } from "./hooks.ts";
import type { Host, SessionState } from "./host.ts";
import type { Card, Panel } from "./panel.ts";
import { REVIEW_QUESTION, preview, severityOf, wakes } from "./watch.ts";
import { PROMPT, build, clipBytes, redact, task, type Built, type Recorder } from "./summary.ts";

export const SETUP =
  "No advisor model is configured. In the profile editor add a child role for this package " +
  '({"origin":"local:sypi-advisor","packageId":"advisor","contributionId":"consult" (and "advisor" for /advisor ask),' +
  '"roleId":"advisor", plus the credentialReference and modelReference of the model to ask}) under Settings → Child work.';

const USAGE = "⚠ Use /advisor ask <question>, /advisor on, /advisor off or /advisor status.";
const WORKING = "◌ Asking the advisor…";
const MAX_ADVICE = 16_000;

interface Invocation {
  readonly occurrenceId: string;
  readonly scope: PluginHostScope;
  readonly invocationId: string;
  readonly remainingMs: number;
}
export interface Advice {
  readonly type: "advice";
  readonly summary: string;
  readonly text: string;
  readonly truncated: boolean;
  readonly meta: readonly { readonly key: string; readonly value: string }[];
}

const fact = (key: string, value: string) => ({
  key: key.slice(0, 80),
  value: value.slice(0, 200),
});
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const approx = (n: number) => (n < 1000 ? `${n}` : `${(n / 1000).toFixed(1)}k`);

export class Advisor {
  private readonly warned = new Map<string, string>();
  private readonly cache = new Map<
    string,
    { configRevision: string; config: Settings; auto: boolean }
  >();
  constructor(
    private readonly host: Host,
    private readonly panel: Panel,
    private readonly recorder: Recorder,
    private readonly workspace: string | undefined,
  ) {}

  /** The hooks' view: the cached settings and auto switch for this session; failures read as off, with a panel notice once per configuration revision. */
  readonly control: Control = async (occurrenceId, scope) => {
    const known = this.cache.get(scope.sessionId);
    if (known?.configRevision === scope.configRevision) return known;
    try {
      const config = await this.host.settings(occurrenceId, scope);
      const { state } = await this.host.load(occurrenceId, scope.sessionId);
      const entry = {
        configRevision: scope.configRevision,
        config,
        auto: state.auto ?? config.auto,
      };
      this.cache.set(scope.sessionId, entry);
      return entry;
    } catch (error) {
      // The panel gets fixed text; the cause goes to the plugin's stderr for diagnosis.
      process.stderr.write(`advisor: settings unreadable: ${String(error).slice(0, 1024)}\n`);
      if (this.warned.get(scope.sessionId) !== scope.configRevision) {
        this.warned.set(scope.sessionId, scope.configRevision);
        await this.panel.show(occurrenceId, scope, {
          status: `⚠ Auto mode is off: the advisor could not read its settings.`,
        });
      }
      return { auto: false, config: DEFAULTS };
    }
  };

  async invoke(handler: string, input: PluginHostJson, call: Invocation): Promise<PluginHostJson> {
    try {
      return handler === "advisor"
        ? await this.command(input, call)
        : await this.consult(input as { question: string; plan?: string }, call);
    } finally {
      this.panel.done(call.occurrenceId);
    }
  }

  /**
   * `run.before_settle`: with `reviewMode` agent-end, the advisor reviews a turn that used tools (once,
   * after the grace turns) and a review at or above `continueSeverity` sends the agent back to work.
   * Any failure lets the turn settle.
   */
  async settle(
    call: Invocation,
    depth: number,
  ): Promise<
    { decision: "settle" } | { decision: "continue"; instruction: string; reason: string }
  > {
    const settle = { decision: "settle" } as const;
    try {
      const { occurrenceId, scope } = call;
      const config = await this.host.settings(occurrenceId, scope);
      const run = this.recorder.run(scope.sessionId, scope.runId);
      // A turn already continued once is not reviewed again, so a review cannot loop.
      if (config.reviewMode !== "agent-end" || depth > 0) return settle;
      if (run.turn <= config.immuneTurns || run.log.length === 0 || run.consults > 0) return settle;
      const { state } = await this.host.load(occurrenceId, scope.sessionId);
      if (state.auto === false) return settle;
      const advice = (await this.consult(
        { question: REVIEW_QUESTION },
        { ...call, remainingMs: Math.min(25_000, call.remainingMs) },
      )) as unknown as Advice;
      const severity = severityOf(advice.text);
      if (!wakes(severity, config.continueSeverity)) return settle;
      return {
        decision: "continue",
        instruction: `The advisor reviewed this turn (${severity}). Weigh it, then fix what is right and say why for the rest:\n${clipBytes(advice.text, 1500)}`,
        reason: `advisor review: ${severity}`,
      };
    } catch {
      return settle;
    } finally {
      this.panel.done(call.occurrenceId);
    }
  }

  private async material(call: Invocation, config: Settings, plan: string, runId?: string) {
    const { scope } = call;
    const run = runId
      ? this.recorder.run(scope.sessionId, runId)
      : this.recorder.latest(scope.sessionId);
    return build(
      {
        lines: this.recorder.lines(scope.sessionId),
        log: run?.log ?? [],
        plan,
        diff: await workingTreeDiff(this.workspace, config.diffBytes),
      },
      config,
    );
  }

  private facts(built: Built, spent: number, state: SessionState, config: Settings) {
    return [
      fact("Sent", built.parts.join(", ") || "the question only"),
      fact(
        "Tokens",
        `~${approx(spent)} now, ~${approx(state.tokens)} of ${approx(config.tokenBudget)} this session`,
      ),
    ];
  }

  private async command(input: PluginHostJson, call: Invocation): Promise<PluginHostJson> {
    const { occurrenceId, scope } = call;
    const said = (input as { arguments?: { text?: unknown } } | null)?.arguments?.text;
    const line = typeof said === "string" ? said.trim() : "";
    const [word = ""] = line.split(/\s+/u);
    const argument = line.slice(word.length).trim();
    const config = await this.host.settings(occurrenceId, scope);
    const show = async (card: Card) => {
      await this.panel.show(occurrenceId, scope, card);
      return { text: [card.status, card.advice].filter(Boolean).join("\n").slice(0, 2000) };
    };
    if (word === "on" || word === "off") {
      const auto = word === "on";
      await this.host.update(occurrenceId, scope.sessionId, (state) => {
        state.auto = auto;
      });
      this.cache.set(scope.sessionId, { configRevision: scope.configRevision, config, auto });
      return show({
        status: auto ? "● Auto mode on" : "○ Auto mode off",
        facts: auto
          ? `Asks for a consult after ${count(config.autoAfterToolCalls, "tool call")} and ${
              config.riskyEdits === "hold"
                ? "holds the first risky change"
                : config.riskyEdits === "nudge"
                  ? "reminds before a risky change"
                  : "never reacts to risky changes"
            }; at most ${count(config.maxConsultsPerTurn, "consult")} per turn.`
          : "The model can still call advisor.consult itself; nothing is asked automatically.",
      });
    }
    if (word === "" || word === "status") {
      const { state } = await this.host.load(occurrenceId, scope.sessionId);
      const auto = state.auto ?? config.auto;
      return show({
        status: auto ? "● Auto mode on" : "○ Auto mode off",
        facts: `Advisor role "${config.role}" · ${count(state.consults, "consult")} this session · ~${approx(state.tokens)} of ${approx(config.tokenBudget)} tokens used · at most ${count(config.maxConsultsPerTurn, "consult")} per turn`,
      });
    }
    if (word !== "ask" || argument === "") return show({ status: USAGE });
    return this.ask(argument, call, config, show);
  }

  private async ask(
    question: string,
    call: Invocation,
    config: Settings,
    show: (card: Card) => Promise<{ text: string }>,
  ): Promise<PluginHostJson> {
    const { occurrenceId, scope } = call;
    const { state } = await this.host.load(occurrenceId, scope.sessionId);
    const built = await this.material(call, config, "");
    const spent = tokens(task(question, built.sections));
    if (state.tokens + spent > config.tokenBudget)
      return show({
        status: "⚠ Token budget reached",
        question,
        facts: `This session has used ~${approx(state.tokens)} of ${approx(config.tokenBudget)} tokens on the advisor; raise tokenBudget in the package settings to ask more.`,
      });
    await this.panel.show(occurrenceId, scope, { status: WORKING, question });
    let advice: string;
    try {
      const done = (await this.host.effect(
        occurrenceId,
        {
          kind: "child.delegate",
          parentRunId: scope.runId,
          roleId: config.role,
          task: task(question, built.sections),
        },
        Math.min(115_000, call.remainingMs),
      )) as { text?: unknown } | null;
      advice = typeof done?.text === "string" ? done.text : "";
    } catch {
      return show({ status: "✗ The advisor could not run", question, advice: SETUP });
    }
    if (advice.trim() === "")
      return show({ status: "✗ The advisor gave no answer", question, advice: SETUP });
    const after = await this.host.update(occurrenceId, scope.sessionId, (next) => {
      next.consults++;
      next.tokens += spent + tokens(advice);
    });
    return show({
      status: "✓ Advice ready",
      question,
      advice: preview(clipBytes(advice, MAX_ADVICE), config.collapsedLines),
      facts: this.facts(built, spent, after, config)
        .map(({ key, value }) => `${key}: ${value}`)
        .join(" · "),
    });
  }

  private async consult(
    input: { question: string; plan?: string },
    call: Invocation,
  ): Promise<PluginHostJson> {
    const { occurrenceId, scope } = call;
    const config = await this.host.settings(occurrenceId, scope);
    const run = this.recorder.run(scope.sessionId, scope.runId);
    const { state } = await this.host.load(occurrenceId, scope.sessionId);
    const stop = async (status: string, text: string): Promise<PluginHostJson> => {
      await this.panel.show(occurrenceId, scope, {
        status,
        question: input.question,
        advice: text,
      });
      return this.advice(status.replace(/^\S+\s/u, ""), text, [
        fact("Consults this turn", `${run.consults} of ${config.maxConsultsPerTurn}`),
      ]);
    };
    if (run.consults >= config.maxConsultsPerTurn)
      return stop(
        "⚠ Consult limit reached",
        `The advisor was already consulted ${count(run.consults, "time")} this turn (limit ${config.maxConsultsPerTurn}). Decide with the advice you have.`,
      );
    const plan = redact(input.plan ?? "");
    const built = await this.material(call, config, plan, scope.runId);
    const question = redact(input.question);
    const spent = tokens(`${PROMPT}${question}${built.sections.join("")}`);
    if (state.tokens + spent > config.tokenBudget)
      return stop(
        "⚠ Token budget reached",
        `This session has used ~${approx(state.tokens)} of ${approx(config.tokenBudget)} tokens on the advisor. Continue without it, or ask the user to raise tokenBudget.`,
      );
    await this.panel.show(occurrenceId, scope, { status: WORKING, question: input.question });
    const offered = expectChildRoles(
      await this.host.effect(occurrenceId, { kind: "child.roles", parentRunId: scope.runId }),
    );
    const role = offered.roles.find((candidate) => candidate.roleId === config.role);
    if (!role) return stop("✗ No advisor configured", SETUP);
    const started = expectChildSnapshot(
      await this.host.effect(
        occurrenceId,
        {
          kind: "child.start",
          parentRunId: scope.runId,
          expectedContextRevision: offered.contextRevision,
          delegationKey: call.invocationId,
          roleId: role.roleId,
          expectedRoleBindingRevision: role.revision,
          task: clipBytes(`${PROMPT}\n\n## Question\n${question}`, 15_500),
          context: built.sections,
        },
        Math.min(115_000, call.remainingMs),
      ),
    );
    const child = expectChildSnapshot(
      await this.host.effect(
        occurrenceId,
        {
          kind: "child.await",
          parentRunId: scope.runId,
          childRunId: started.child.execution.runId,
        },
        Math.min(115_000, call.remainingMs),
      ),
    );
    const text = child.result?.text ?? "";
    run.consults++;
    run.sinceConsult = 0;
    run.held = undefined;
    const after = await this.host.update(occurrenceId, scope.sessionId, (next) => {
      next.consults++;
      next.tokens += spent + tokens(text);
    });
    const answer =
      text.trim() === ""
        ? `The advisor did not answer (${child.outcome ?? child.lifecycle}). Continue with your own judgment.`
        : text;
    const facts = [
      fact("Model", child.served?.model ?? role.modelReference),
      ...this.facts(built, spent, after, config),
      fact("Consults this turn", `${run.consults} of ${config.maxConsultsPerTurn}`),
    ];
    await this.panel.show(occurrenceId, scope, {
      status: text.trim() === "" ? "✗ The advisor gave no answer" : "✓ Advice ready",
      question: input.question,
      advice: preview(clipBytes(answer, MAX_ADVICE), config.collapsedLines),
      facts: facts.map(({ key, value }) => `${key}: ${value}`).join(" · "),
    });
    return this.advice(`Advice from ${role.label}`, answer, facts);
  }

  private advice(summary: string, text: string, meta: Advice["meta"]): PluginHostJson {
    const shown = clipBytes(text, MAX_ADVICE);
    const advice: Advice = {
      type: "advice",
      summary: summary.slice(0, 400),
      text: shown,
      truncated: shown !== text,
      meta,
    };
    return toHostJson(advice);
  }
}
