import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import { SEGMENTS, type Configuration, type SegmentId } from "./config.ts";
import type { Focus } from "./focus.ts";
import {
  batterySegment,
  clockSegment,
  costSegment,
  focusSegment,
  gitSegment,
  HIDDEN,
  loadSegment,
  modelSegment,
  versionsSegment,
  type Shown,
  type Usage,
} from "./format.ts";
import type { Host } from "./host.ts";
import { panelChildren } from "./panel.ts";
import { PRESETS, patchToml } from "./presets.ts";
import type { Probes } from "./probes.ts";
import type { Publisher } from "./publish.ts";
import type { Enabled } from "./state.ts";

type Observed = PluginHostMethodMap["plugin.observe"]["params"];
export type Outcome = { readonly status: "unchanged" };
const UNCHANGED: Outcome = { status: "unchanged" };
/** The longest text `workspace.write` takes as a whole file. */
const WRITE_LIMIT = 24 * 1024;
/** Fixed reading intervals for the segments that run a program; git follows `refreshSeconds`. */
const BATTERY_MS = 60_000;
const VERSIONS_MS = 10 * 60_000;
const SESSIONS = 32;

/** The segments: computed on request hooks, usage events, commands and panel presses, never on a timer. */
export class Styles {
  private readonly usage = new Map<string, Usage & { model: string }>();
  private readonly counted = new Set<string>();
  private readonly cache = new Map<string, { at: number; shown: Shown }>();
  constructor(
    private readonly host: Host,
    private readonly publisher: Publisher,
    private readonly probes: Probes,
    readonly focus: Focus,
    private readonly enabled: Enabled,
    private readonly workspace: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** The segments that are shown and computed: the last applied preset's, else the package settings'. */
  private on(config: Configuration): readonly SegmentId[] {
    return this.enabled.get() ?? config.segments;
  }

  private async slow(id: SegmentId, ttl: number, read: () => Promise<Shown>): Promise<Shown> {
    const at = this.now();
    const hit = this.cache.get(id);
    if (hit && at - hit.at < ttl) return hit.shown;
    let shown = HIDDEN;
    try {
      shown = await read();
    } catch {
      // A failed read hides the segment until the next one.
    }
    this.cache.set(id, { at, shown });
    return shown;
  }

  private read(id: SegmentId, session: string, config: Configuration): Promise<Shown> | Shown {
    switch (id) {
      case "git":
        return this.slow(id, config.refreshSeconds * 1000, async () =>
          gitSegment(await this.probes.git()),
        );
      case "clock":
        return clockSegment(this.now(), config.clock24h);
      case "battery":
        return this.slow(id, BATTERY_MS, async () => batterySegment(await this.probes.battery()));
      case "cost":
        return costSegment(this.usage.get(session));
      case "model":
        return modelSegment(this.usage.get(session)?.model);
      case "load": {
        const { load1, cpus } = this.probes.load();
        return loadSegment(load1, cpus);
      }
      case "versions":
        return this.slow(id, VERSIONS_MS, async () =>
          versionsSegment(await this.probes.versions()),
        );
      case "focus":
        return focusSegment(this.focus.state(session, this.now()));
    }
  }

  /** Publishes `ids` (default all): a segment that is off reads nothing and, never having been shown, publishes nothing. */
  private async refresh(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    ids: readonly SegmentId[] = SEGMENTS,
  ) {
    const on = new Set(this.on(config));
    await Promise.all(
      ids.map(async (id) => {
        const { text, tone, template } = on.has(id)
          ? await this.read(id, scope.sessionId, config)
          : HIDDEN;
        await this.publisher.status(
          occurrenceId,
          scope,
          id,
          text,
          config.tones ? tone : "neutral",
          template,
        );
      }),
    );
  }

  /** `model.before_request`: keeps the segments current while the person works. */
  async hook(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    try {
      const config = await this.host.settings(occurrenceId, input.scope);
      await this.refresh(occurrenceId, input.scope, config);
    } catch (error) {
      process.stderr.write(`status-styles: hook: ${String(error).slice(0, 300)}\n`);
    }
    return UNCHANGED;
  }

  /** `model.usage`: adds the call to the session's cost and tokens and names the model. */
  async observe(params: Observed): Promise<void> {
    const { event } = params;
    if (event.phase !== "model.usage" || !event.usage || event.context.kind !== "operation") return;
    const { scope } = event.context;
    const config = await this.host.settings(params.occurrenceId, scope);
    const key = `${scope.sessionId}/${scope.operationId}/${event.relatedId ?? event.eventId}`;
    if (this.counted.has(key)) return;
    if (this.counted.size >= 512) this.counted.clear();
    this.counted.add(key);
    const { usage } = event;
    const before = this.usage.get(scope.sessionId);
    this.usage.delete(scope.sessionId);
    this.usage.set(scope.sessionId, {
      usd: usage.costUsd === null ? (before?.usd ?? null) : (before?.usd ?? 0) + usage.costUsd,
      tokens: (before?.tokens ?? 0) + (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0),
      model: usage.modelId,
    });
    if (this.usage.size > SESSIONS) this.usage.delete(this.usage.keys().next().value as string);
    await this.refresh(params.occurrenceId, scope, config, ["cost", "model"]);
  }

  private async show(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    notice: string,
  ) {
    const live: Partial<Record<SegmentId, string>> = {};
    for (const id of SEGMENTS) live[id] = (await this.read(id, scope.sessionId, config)).text;
    const state = this.focus.state(scope.sessionId, this.now());
    await this.publisher.panel(
      occurrenceId,
      scope,
      panelChildren({
        notice,
        live,
        focus:
          state.kind === "running"
            ? `Focus: ${Math.ceil(state.remainingMs / 60_000)} min left.`
            : state.kind === "done"
              ? "Focus session finished."
              : `No focus session. Start one for ${config.focusMinutes} min, or run /focus-timer start <minutes>.`,
        shown: this.on(config),
        overridden: this.enabled.get() !== undefined,
      }),
      notice || "Status styles",
    );
    await this.refresh(occurrenceId, scope, config);
    return { status: notice === "" ? "shown" : notice.slice(0, 256) };
  }

  /** Writes the preset's layout to the project's settings file once the person approves the diff. */
  private async apply(occurrenceId: string, id: string): Promise<string> {
    const preset = PRESETS.find((item) => item.id === id);
    if (!preset) return "That preset is no longer available.";
    const path = join(this.workspace, ".sypi", "settings.toml");
    let existing: string | null = null;
    let digest: string | null = null;
    try {
      const bytes = readFileSync(path);
      existing = bytes.toString("utf8");
      digest = createHash("sha256").update(bytes).digest("hex");
    } catch {
      // No project settings file yet: the write creates it.
    }
    const newText = patchToml(existing, preset);
    if (Buffer.byteLength(newText) > WRITE_LIMIT)
      return "Not applied: .sypi/settings.toml is too large for the host to rewrite.";
    try {
      await this.host.effect(
        occurrenceId,
        { kind: "workspace.write", path, expectedDigest: digest, newText },
        120_000,
      );
    } catch (error) {
      return `Not applied: ${String(error)
        .replace(/^Error: /u, "")
        .slice(0, 200)}. Nothing was changed.`;
    }
    this.enabled.set(preset.segments);
    return `Applied ${preset.name}: .sypi/settings.toml now sets the status line layout.`;
  }

  private startFocus(session: string, config: Configuration, minutes?: number): string {
    this.focus.start(session, minutes ?? config.focusMinutes, this.now());
    return `Focus started for ${minutes ?? config.focusMinutes} min.${this.on(config).includes("focus") ? "" : " Turn on the focus segment (package settings or the Full preset) to see it in the status line."}`;
  }

  /** `/status-style` opens the panel. */
  async command(occurrenceId: string, scope: PluginHostScope, said: string) {
    if (said.trim() !== "") throw new Error("Use /status-style");
    return this.show(occurrenceId, scope, await this.host.settings(occurrenceId, scope), "");
  }

  /** `/focus-timer`, `/focus-timer start [minutes]`, `/focus-timer stop`. */
  async focusCommand(occurrenceId: string, scope: PluginHostScope, said: string) {
    const config = await this.host.settings(occurrenceId, scope);
    const [word = "", amount, extra] = said.trim().toLowerCase().split(/\s+/u);
    const minutes = amount === undefined ? undefined : Number(amount);
    let status: string;
    if (word === "stop" && amount === undefined)
      status = this.focus.stop(scope.sessionId)
        ? "Focus stopped."
        : "No focus session was running.";
    else if (
      (word === "" || word === "start") &&
      extra === undefined &&
      (minutes === undefined || (Number.isInteger(minutes) && minutes >= 1 && minutes <= 180))
    ) {
      const state = this.focus.state(scope.sessionId, this.now());
      status =
        word === "" && state.kind === "running"
          ? `Focus: ${Math.ceil(state.remainingMs / 60_000)} min left.`
          : this.startFocus(scope.sessionId, config, minutes);
    } else throw new Error("Use /focus-timer start [minutes (1-180)] or /focus-timer stop");
    // The host shows nothing for a command's status, so the answer goes to the panel.
    return this.show(occurrenceId, scope, config, status);
  }

  /** A press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    const config = await this.host.settings(occurrenceId, scope);
    let notice = "";
    if (value.kind !== "press") notice = "Not changed: that action is not supported.";
    else if (nodeId.startsWith("apply:")) notice = await this.apply(occurrenceId, nodeId.slice(6));
    else if (nodeId === "focus:start") notice = this.startFocus(scope.sessionId, config);
    else if (nodeId === "focus:stop")
      notice = this.focus.stop(scope.sessionId)
        ? "Focus stopped."
        : "No focus session was running.";
    else if (nodeId === "reset") {
      this.enabled.set(undefined);
      notice = "Segments now follow the package settings.";
    } else if (nodeId !== "refresh") notice = "That action is no longer available.";
    if (nodeId === "refresh") this.cache.clear();
    return this.show(occurrenceId, scope, config, notice);
  }
}
