import process from "node:process";
import { getInhibitorCommand } from "./inhibitors.js";
import { liveProcessFactory, startInhibitor, stopInhibitor } from "./process.js";
import { settingsPath, SettingsStore } from "./settings.js";
const STATUS_KEY = "caffeinate";
export class CaffeinateController {
  settingsStore;
  discovery;
  processes;
  settings = {
    version: 1,
    mode: "display",
    updatedAt: 0,
  };
  child;
  command;
  settingsLoaded = false;
  activeTurns = 0;
  manuallyStopped = false;
  available = true;
  lastError;
  constructor(options = {}) {
    this.settingsStore = options.settings ?? new SettingsStore();
    this.discovery = options.discovery ?? {};
    this.processes = options.processes ?? liveProcessFactory;
  }
  mode() {
    return this.settings.mode;
  }
  isActive() {
    return this.child !== undefined;
  }
  sessionStart(ctx) {
    this.loadSettings(ctx);
    this.manuallyStopped = false;
    this.updateStatus(ctx);
  }
  agentStart(ctx) {
    this.loadSettings(ctx);
    this.manuallyStopped = false;
    this.activeTurns += 1;
    if (this.activeTurns === 1) this.start(ctx, true);
  }
  agentEnd(ctx) {
    this.activeTurns = Math.max(0, this.activeTurns - 1);
    if (this.activeTurns === 0) this.stop(ctx, "agent finished", true);
    this.updateStatus(ctx);
  }
  sessionShutdown(ctx) {
    this.activeTurns = 0;
    this.manuallyStopped = true;
    this.stop(ctx, "session shutdown", false);
    ctx.ui.setStatus(STATUS_KEY, undefined);
  }
  setMode(ctx, mode) {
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
  stopManually(ctx) {
    this.manuallyStopped = true;
    this.activeTurns = 0;
    this.stop(ctx, "manual stop", true);
    this.updateStatus(ctx);
  }
  status(ctx) {
    ctx.ui.notify(this.statusText(), this.available ? "info" : "warning");
    this.updateStatus(ctx);
  }
  loadSettings(ctx) {
    if (this.settingsLoaded) return;
    this.settings = this.settingsStore.load((message) => ctx.ui.notify(message, "warning"));
    this.settingsLoaded = true;
  }
  start(ctx, notify) {
    if (this.child !== undefined) return;
    const command = getInhibitorCommand(this.settings.mode, this.discovery);
    if (command === undefined) {
      this.available = false;
      this.lastError = `no supported sleep inhibitor found for ${this.discovery.platform ?? process.platform}`;
      if (notify) ctx.ui.notify(`caffeinate: ${this.lastError}`, "warning");
      this.updateStatus(ctx);
      return;
    }
    let child;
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
  processFailed(ctx, child, message) {
    if (child === undefined || this.child !== child) return;
    this.child = undefined;
    this.command = undefined;
    this.available = false;
    this.lastError = message;
    ctx.ui.notify(`caffeinate: ${message}`, "warning");
    this.updateStatus(ctx);
  }
  stop(ctx, reason, notify) {
    const child = this.child;
    const command = this.command;
    this.child = undefined;
    this.command = undefined;
    if (child !== undefined) stopInhibitor(child, command);
    if (notify && child !== undefined) ctx.ui.notify(`caffeinate: released (${reason})`, "info");
  }
  updateStatus(ctx) {
    if (this.child !== undefined) ctx.ui.setStatus(STATUS_KEY, `caffeinate: ${this.modeLabel()}`);
    else if (!this.available) ctx.ui.setStatus(STATUS_KEY, "caffeinate: unavailable");
    else ctx.ui.setStatus(STATUS_KEY, undefined);
  }
  statusText() {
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
  modeLabel() {
    return this.settings.mode === "sleep" ? "system awake" : "display awake";
  }
  errorText(error) {
    return error instanceof Error ? error.message : String(error);
  }
  exitText(code, signal) {
    return signal === null ? `with code ${code ?? "unknown"}` : `with signal ${signal}`;
  }
}
