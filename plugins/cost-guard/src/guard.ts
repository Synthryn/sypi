import type { PluginHostMethodMap, PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import { blocking, meters, tightest } from "./budget.ts";
import type { Configuration } from "./config.ts";
import { money, segment, sentence } from "./format.ts";
import type { Host } from "./host.ts";
import { costOf, dayKey, type Ledger } from "./ledger.ts";
import { panelChildren, type Node } from "./panel.ts";
import type { Publisher } from "./publish.ts";

export type Outcome =
  | { readonly status: "unchanged" }
  | { readonly status: "replaced"; readonly value: { readonly instructions: readonly string[] } }
  | { readonly status: "refused"; readonly reason: "policy"; readonly message: string };
const UNCHANGED: Outcome = { status: "unchanged" };
const TONES = { ok: "neutral", warn: "warning", stop: "danger" } as const;
const RAISE_HINT = 'Open /budget and press "Raise limit" (or run /budget raise) to continue.';

// Sent only when a limit is reached and requests still go out (hardStop off).
const WRAP_UP =
  "A budget limit is reached. Checkpoint your work now (save state, leave nothing half-done), then list the next steps and stop.";

type Observed = PluginHostMethodMap["plugin.observe"]["params"];

/** The budget: counts every finished model call, warns at thresholds, and refuses a request once a limit is reached. */
export class Guard {
  constructor(
    private readonly host: Host,
    private readonly ledger: Ledger,
    private readonly publisher: Publisher,
    private readonly now: () => number = Date.now,
  ) {}

  private status(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const at = this.now();
    const all = meters(config, this.ledger, scope.sessionId, at);
    const today = this.ledger.total(dayKey(at, config.utc)).usd;
    const meter = tightest(all);
    return this.publisher.status(
      occurrenceId,
      scope,
      config.statusSegment ? segment(config, meter, today) : "",
      config.statusTone && meter ? TONES[meter.level] : "neutral",
    );
  }

  /** `message.before_request` keeps the status line current; `model.before_request` refuses once a limit is reached. */
  async hook(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    try {
      const config = await this.host.settings(occurrenceId, input.scope);
      if (!config.enabled) return UNCHANGED;
      if (input.phase === "message.before_request")
        await this.status(occurrenceId, input.scope, config);
      else if (input.phase === "model.before_request") {
        const all = meters(config, this.ledger, input.scope.sessionId, this.now());
        const stops = blocking(config, all);
        if (stops.length > 0)
          return {
            status: "refused",
            reason: "policy",
            // The runtime shows only the first 200 characters: the way out comes first.
            message: `Budget reached, nothing was sent. Run /budget raise to continue this session. ${stops.map((meter) => sentence(config, meter)).join(" ")}`,
          };
        if (all.some((meter) => meter.level === "stop"))
          return {
            status: "replaced",
            value: { instructions: [...input.instructions, WRAP_UP] },
          };
      }
    } catch (error) {
      process.stderr.write(`cost-guard: hook: ${String(error).slice(0, 300)}\n`);
    }
    return UNCHANGED;
  }

  /** `model.usage`: counts the call, then warns about each threshold it crossed. */
  async observe(params: Observed): Promise<void> {
    const { event } = params;
    if (event.phase !== "model.usage" || !event.usage || event.context.kind !== "operation") return;
    const { scope } = event.context;
    const config = await this.host.settings(params.occurrenceId, scope);
    if (!config.enabled) return;
    const { usage } = event;
    const at = usage.finishedAtMs ?? this.now();
    const counted = {
      input: usage.inputTokens,
      output: usage.outputTokens,
      cached: usage.cachedInputTokens,
      costUsd: usage.costUsd,
    };
    const first = this.ledger.record(
      {
        sessionId: scope.sessionId,
        model: usage.modelId,
        // An effect id repeats from one submission to the next: the operation tells them apart.
        effectId: `${scope.operationId}/${event.relatedId ?? event.eventId}`,
        at,
        day: dayKey(at, config.utc),
      },
      counted,
      costOf(config, usage.modelId, counted),
      config.retainDays,
    );
    if (!first) return;
    const all = meters(config, this.ledger, scope.sessionId, this.now());
    await this.status(params.occurrenceId, scope, config);
    if (!config.notify) return;
    const crossed = all.filter(
      (meter) =>
        meter.crossed > 0 &&
        this.ledger.alert(
          `${meter.period}|${meter.kind}|${meter.id}|${meter.crossed}|${meter.limit}`,
        ),
    );
    if (crossed.length === 0) return;
    const stop = crossed.some((meter) => meter.level === "stop");
    await this.publisher.notice(
      params.occurrenceId,
      scope,
      stop && config.hardStop ? "error" : "warning",
      `Budget: ${crossed.map((meter) => sentence(config, meter)).join(" ")}${stop && config.hardStop ? ` ${RAISE_HINT}` : ""}`,
    );
  }

  private children(config: Configuration, sessionId: string, notice: string): Node[] {
    const at = this.now();
    const today = dayKey(at, config.utc);
    const month = today.slice(0, 7);
    return panelChildren({
      config,
      meters: meters(config, this.ledger, sessionId, at),
      periods: [
        {
          label: `Today · ${today}`,
          total: this.ledger.total(today),
          models: this.ledger.models(today),
        },
        {
          label: `This month · ${month}`,
          total: this.ledger.total(month),
          models: this.ledger.models(month),
        },
      ],
      session: this.ledger.session(sessionId),
      notice,
    });
  }

  private raise(config: Configuration, scope: PluginHostScope): string {
    if (config.raiseAmount <= 0 && config.raiseTokens <= 0)
      return "Not raised: raiseAmount and raiseTokens are both 0 in the package settings.";
    this.ledger.raise(
      scope.sessionId,
      config.raiseAmount / config.currencyRate,
      config.raiseTokens,
      this.now(),
    );
    return `Raised every limit for this session by ${money(config, config.raiseAmount / config.currencyRate)} / ${config.raiseTokens} tokens.`;
  }

  private async show(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    notice: string,
  ) {
    await this.publisher.panel(
      occurrenceId,
      scope,
      this.children(config, scope.sessionId, notice),
      notice || "Budget",
    );
    await this.status(occurrenceId, scope, config);
    return { status: notice === "" ? "shown" : notice.slice(0, 256) };
  }

  /** `/budget` shows the panel; `/budget raise` raises this session's limits first. */
  async command(occurrenceId: string, scope: PluginHostScope, said: string) {
    const config = await this.host.settings(occurrenceId, scope);
    const word = said.trim().toLowerCase();
    if (word !== "" && word !== "raise" && word !== "refresh")
      throw new Error("Use /budget or /budget raise");
    return this.show(
      occurrenceId,
      scope,
      config,
      word === "raise" ? this.raise(config, scope) : "",
    );
  }

  /** A press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    const config = await this.host.settings(occurrenceId, scope);
    const notice =
      value.kind !== "press"
        ? "Not changed: that action is not supported."
        : nodeId === "raise"
          ? this.raise(config, scope)
          : nodeId === "refresh"
            ? ""
            : "That action is no longer available.";
    return this.show(occurrenceId, scope, config, notice);
  }
}
