import process from "node:process";
import type {
  ExtensionCommandContext,
  ExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import { getInhibitorCommand, type InhibitorDiscovery } from "./inhibitors.ts";
import {
  liveProcessFactory,
  startInhibitor,
  stopInhibitor,
  type ProcessFactory,
} from "./process.ts";
import { settingsPath, SettingsStore, type CaffeinateSettings } from "./settings.ts";
import type { CaffeinateMode, InhibitorCommand, ProcessHandle } from "./types.ts";

export interface CaffeinateControllerOptions {
  readonly settings?: SettingsStore;
  readonly discovery?: InhibitorDiscovery;
  readonly processes?: ProcessFactory;
}

const STATUS_KEY = "caffeinate";

export class CaffeinateController {
  private readonly settingsStore: SettingsStore;
  private readonly discovery: InhibitorDiscovery;
  private readonly processes: ProcessFactory;
  private settings: CaffeinateSettings = {
    version: 1,
    mode: "display",
    updatedAt: 0,
  };
  private child: ProcessHandle | undefined;
  private command: InhibitorCommand | undefined;
  private settingsLoaded = false;
  private activeTurns = 0;
  private manuallyStopped = false;
  private available = true;
  private lastError: string | undefined;

  constructor(options: CaffeinateControllerOptions = {}) {
    this.settingsStore = options.settings ?? new SettingsStore();
    this.discovery = options.discovery ?? {};
    this.processes = options.processes ?? liveProcessFactory;
  }

  mode(): CaffeinateMode {
    return this.settings.mode;
  }

  isActive(): boolean {
    return this.child !== undefined;
  }

  sessionStart(ctx: ExtensionContext): void {
    this.loadSettings(ctx);
    this.manuallyStopped = false;
    this.updateStatus(ctx);
  }

  agentStart(ctx: ExtensionContext): void {
    this.loadSettings(ctx);
    this.manuallyStopped = false;
    this.activeTurns += 1;
    if (this.activeTurns === 1) this.start(ctx, true);
  }

  agentEnd(ctx: ExtensionContext): void {
    this.activeTurns = Math.max(0, this.activeTurns - 1);
    if (this.activeTurns === 0) this.stop(ctx, "agent finished", true);
    this.updateStatus(ctx);
  }

  sessionShutdown(ctx: ExtensionContext): void {
    this.activeTurns = 0;
    this.manuallyStopped = true;
    this.stop(ctx, "session shutdown", false);
    ctx.ui.setStatus(STATUS_KEY, undefined);
  }

  setMode(ctx: ExtensionCommandContext, mode: CaffeinateMode): void {
    this.loadSettings(ctx);
    try {
      this.settings = this.settingsStore.save(mode, (message) => ctx.ui.notify(message, "warning"));
    } catch (error) {
      ctx.ui.notify(`caffeinate: settings were not saved: ${this.errorText(error)}`, "warning");
      return;
    }
    if (this.child !== undefined) {
      this.stop(ctx, "mode changed", false);
      if (this.activeTurns > 0 && !this.manuallyStopped) this.start(ctx, false);
    }
    ctx.ui.notify(`caffeinate: mode set to ${this.modeLabel()}`, "info");
    this.updateStatus(ctx);
  }

  stopManually(ctx: ExtensionCommandContext): void {
    this.manuallyStopped = true;
    this.activeTurns = 0;
    this.stop(ctx, "manual stop", true);
    this.updateStatus(ctx);
  }

  status(ctx: ExtensionCommandContext): void {
    ctx.ui.notify(this.statusText(), this.available ? "info" : "warning");
    this.updateStatus(ctx);
  }

  private loadSettings(ctx: ExtensionContext): void {
    if (this.settingsLoaded) return;
    this.settings = this.settingsStore.load((message) => ctx.ui.notify(message, "warning"));
    this.settingsLoaded = true;
  }

  private start(ctx: ExtensionContext, notify: boolean): void {
    if (this.child !== undefined) return;
    const command = getInhibitorCommand(this.settings.mode, this.discovery);
    if (command === undefined) {
      this.available = false;
      this.lastError = `no supported sleep inhibitor found for ${this.discovery.platform ?? process.platform}`;
      if (notify) ctx.ui.notify(`caffeinate: ${this.lastError}`, "warning");
      this.updateStatus(ctx);
      return;
    }
    let child: ProcessHandle | undefined;
    try {
      child = startInhibitor(
        command,
        this.processes,
        (error) =>
          this.processFailed(ctx, child, `${command.description} failed: ${error.message}`),
        (code, signal) =>
          this.processFailed(
            ctx,
            child,
            `${command.description} exited ${this.exitText(code, signal)}`,
          ),
        {
          ...(this.discovery.platform === undefined ? {} : { platform: this.discovery.platform }),
          ...(this.discovery.environment === undefined
            ? {}
            : { environment: this.discovery.environment }),
        },
      );
      this.child = child;
      this.command = command;
      this.available = true;
      this.lastError = undefined;
      if (notify) ctx.ui.notify(`caffeinate: keeping ${this.modeLabel()}`, "info");
      this.updateStatus(ctx);
    } catch (error) {
      this.available = false;
      this.lastError = this.errorText(error);
      ctx.ui.notify(`caffeinate: unable to start inhibitor: ${this.lastError}`, "warning");
      this.updateStatus(ctx);
    }
  }

  private processFailed(
    ctx: ExtensionContext,
    child: ProcessHandle | undefined,
    message: string,
  ): void {
    if (child === undefined || this.child !== child) return;
    this.child = undefined;
    this.command = undefined;
    this.available = false;
    this.lastError = message;
    ctx.ui.notify(`caffeinate: ${message}`, "warning");
    this.updateStatus(ctx);
  }

  private stop(ctx: ExtensionContext, reason: string, notify: boolean): void {
    const child = this.child;
    const command = this.command;
    this.child = undefined;
    this.command = undefined;
    if (child !== undefined) stopInhibitor(child, command);
    if (notify && child !== undefined) ctx.ui.notify(`caffeinate: released (${reason})`, "info");
  }

  private updateStatus(ctx: ExtensionContext): void {
    if (this.child !== undefined) ctx.ui.setStatus(STATUS_KEY, `caffeinate: ${this.modeLabel()}`);
    else if (!this.available) ctx.ui.setStatus(STATUS_KEY, "caffeinate: unavailable");
    else ctx.ui.setStatus(STATUS_KEY, undefined);
  }

  private statusText(): string {
    const state =
      this.child === undefined
        ? this.available
          ? "idle; starts on the next agent run"
          : `unavailable; ${this.lastError ?? "no inhibitor"}`
        : `active via ${this.command?.description ?? "platform inhibitor"}`;
    return [
      `caffeinate: ${state}`,
      `caffeinate: mode ${this.modeLabel()}`,
      `caffeinate: settings ${settingsPath()}`,
    ].join("\n");
  }

  private modeLabel(): string {
    return this.settings.mode === "sleep" ? "system awake" : "display awake";
  }

  private errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private exitText(code: number | null, signal: NodeJS.Signals | null): string {
    return signal === null ? `with code ${code ?? "unknown"}` : `with signal ${signal}`;
  }
}
