import type { PluginHostMethodMap, PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import { blocking, meters, tightest } from "./budget.ts";
import { SettingError, type Configuration } from "./config.ts";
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

/** The runtime shows only the first 200 characters: the way out comes first. */
const refusal = (message: string): Outcome => ({ status: "refused", reason: "policy", message });
const log = (error: unknown) =>
  void process.stderr.write(`cost-guard: hook: ${String(error).slice(0, 300)}\n`);

export class Guard {
  /** Usage that came in while the settings or the ledger could not be read; counted before the next request. */
  private readonly uncounted: Observed["event"][] = [];
  /** The last settings that could be read: what is still uncounted when the process ends is counted by them. */
  private known: Configuration | undefined;
  /** Why the host stopped reporting usage; it does not start again by itself. */
  private ended: string | undefined;
  /** The same, until a refusal said that usage is missing. */
  private missed: string | undefined;
  private toldUnsaved = false;

  constructor(
    private readonly host: Host,
    private readonly ledger: Ledger,
    private readonly publisher: Publisher,
    /** Asks the host for the usage reports. */
    private readonly subscribe: () => Promise<unknown>,
    private readonly now: () => number = Date.now,
  ) {}

  private async status(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const at = this.now();
    const all = meters(config, this.ledger, scope.sessionId, at);
    const today = this.ledger.total(dayKey(at, config.utc)).usd;
    const meter = tightest(all);
    await this.publisher.status(
      occurrenceId,
      scope,
      config.statusSegment ? segment(config, meter, today) : "",
      config.statusTone && meter ? TONES[meter.level] : "neutral",
    );
  }

  async hook(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    if (input.phase === "model.before_request") return this.check(occurrenceId, input);
    try {
      const config = await this.host.settings(occurrenceId, input.scope);
      if (!config.enabled || input.phase !== "message.before_request") return UNCHANGED;
      this.ledger.refresh();
      await this.status(occurrenceId, input.scope, config);
    } catch (error) {
      // Only the status line: it never holds a request back.
      log(error);
    }
    return UNCHANGED;
  }

  /** Whether a model request may go out. Not knowing whether a limit is reached refuses it. */
  private async check(
    occurrenceId: string,
    input: Extract<PluginTransformInput, { phase: "model.before_request" }>,
  ): Promise<Outcome> {
    let config: Configuration;
    try {
      config = await this.host.settings(occurrenceId, input.scope);
    } catch (error) {
      if (!(error instanceof SettingError))
        return refusal(
          `Nothing was sent. Send it again, or turn Cost guard off in /plugins: its settings could not be read (${String(error)}).`,
        );
      return error.off
        ? UNCHANGED
        : refusal(
            `Nothing was sent. Correct the row "Package cost-guard" in /profile, or turn Cost guard off in /plugins: ${error.why}.`,
          );
    }
    this.known = config;
    if (!config.enabled) return UNCHANGED;
    await this.resume();
    let unread: string | undefined;
    try {
      this.ledger.refresh();
      for (const event of this.uncounted.splice(0)) this.count(event, config);
    } catch (error) {
      unread = String(error);
      log(error);
    }
    const all = meters(config, this.ledger, input.scope.sessionId, this.now());
    // Without a limit that stops requests, an unreadable ledger switches nothing off.
    if (config.hardStop && all.length > 0) {
      if (unread !== undefined)
        return refusal(
          `Nothing was sent. Turn Cost guard off in /plugins or move its spend file away: it cannot be read (${unread}). File: ${this.ledger.file}`,
        );
      const { restarted } = this.ledger;
      if (restarted !== undefined) {
        this.ledger.told();
        return refusal(
          `Nothing was sent. Send it again to go on: Cost guard's spend file was damaged or removed, so spending counts from zero again.${restarted.file === "" ? "" : ` The old file is ${restarted.file}`}`,
        );
      }
      if (this.ended !== undefined)
        return refusal(
          `Nothing was sent. Turn Cost guard off in /plugins or restart SyPi: what requests cost is no longer reported to it (${this.ended}).`,
        );
      if (this.missed !== undefined) {
        const why = this.missed;
        this.missed = undefined;
        return refusal(
          `Nothing was sent. Send it again to go on: some spending since the last request was not reported to Cost guard and is not counted (${why}).`,
        );
      }
    }
    const stops = blocking(config, all);
    if (stops.length > 0)
      return refusal(
        `Budget reached, nothing was sent. Run /budget raise to continue this session. ${stops.map((meter) => sentence(config, meter)).join(" ")}`,
      );
    return all.some((meter) => meter.level === "stop")
      ? { status: "replaced", value: { instructions: [...input.instructions, WRAP_UP] } }
      : UNCHANGED;
  }

  /** The host reports no more usage: it gave up on a report, or too many were waiting. */
  reportsEnded(reason: string): void {
    this.ended = reason;
    this.missed = reason;
  }

  /** Asks for the reports again after they ended. */
  private async resume(): Promise<void> {
    const reason = this.ended;
    if (reason === undefined) return;
    // Before the answer, so requests that go out together do not each subscribe.
    this.ended = undefined;
    try {
      await this.subscribe();
    } catch (error) {
      this.ended = reason;
      log(error);
    }
  }

  /** The process ends: counts what is left and writes what is not in the file yet. */
  finish(): void {
    const config = this.known;
    if (config?.enabled) for (const event of this.uncounted.splice(0)) this.count(event, config);
    this.ledger.flush();
  }

  /** Adds one finished call to the ledger; false when it was counted before. */
  private count(event: Observed["event"], config: Configuration): boolean {
    const { context, usage } = event;
    if (!usage || context.kind !== "operation") return false;
    const { scope } = context;
    const at = usage.finishedAtMs ?? this.now();
    const counted = {
      input: usage.inputTokens,
      output: usage.outputTokens,
      cached: usage.cachedInputTokens,
      costUsd: usage.costUsd,
    };
    return this.ledger.record(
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
  }

  /** Never throws: the host ends the reports for good when one fails, and the limit with them. */
  async observe(params: Observed): Promise<void> {
    const { event } = params;
    if (event.phase !== "model.usage" || !event.usage || event.context.kind !== "operation") return;
    const { scope } = event.context;
    let config: Configuration;
    try {
      config = await this.host.settings(params.occurrenceId, scope);
      this.known = config;
      if (config.enabled) this.ledger.refresh();
    } catch (error) {
      if (error instanceof SettingError && error.off) return;
      this.uncounted.push(event);
      log(error);
      return;
    }
    if (!config.enabled || !this.count(event, config)) return;
    const all = meters(config, this.ledger, scope.sessionId, this.now());
    await this.status(params.occurrenceId, scope, config).catch(log);
    await this.unsaved(params.occurrenceId, scope).catch(log);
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
    await this.publisher
      .notice(
        params.occurrenceId,
        scope,
        stop && config.hardStop ? "error" : "warning",
        `Budget: ${crossed.map((meter) => sentence(config, meter)).join(" ")}${stop && config.hardStop ? ` ${RAISE_HINT}` : ""}`,
      )
      .catch(log);
  }

  /** Says once that spending waits to be written; it counts here, but other folders do not see it. */
  private async unsaved(occurrenceId: string, scope: PluginHostScope): Promise<void> {
    const { problem } = this.ledger;
    if (problem !== undefined && !this.toldUnsaved)
      await this.publisher.notice(
        occurrenceId,
        scope,
        "warning",
        `Budget: spending could not be saved and counts in this folder only. It is tried again with each request. ${problem}`,
      );
    this.toldUnsaved = problem !== undefined;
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

  async command(occurrenceId: string, scope: PluginHostScope, said: string) {
    const config = await this.host.settings(occurrenceId, scope);
    this.ledger.refresh();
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

  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    const config = await this.host.settings(occurrenceId, scope);
    this.ledger.refresh();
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
