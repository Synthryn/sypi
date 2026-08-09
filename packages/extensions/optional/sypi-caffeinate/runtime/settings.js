import { join } from "node:path";
import { Type } from "typebox";
import { Check } from "typebox/value";
import {
  extensionStateDir,
  readAtomicStateObject,
  updateAtomicStateObject,
} from "@synthryn/sypi-coding-agent/extension-api";
export const SETTINGS_VERSION = 1;
export const DEFAULT_MODE = "display";
const SettingsSchema = Type.Object({
  version: Type.Literal(SETTINGS_VERSION),
  mode: Type.Union([Type.Literal("sleep"), Type.Literal("display")]),
  updatedAt: Type.Number(),
});
export function settingsPath() {
  return join(extensionStateDir("caffeinate"), "settings.json");
}
function liveIO() {
  return {
    read: () => readAtomicStateObject(settingsPath()),
    update: (mutate) => updateAtomicStateObject(settingsPath(), mutate),
  };
}
function defaults(now) {
  return { version: SETTINGS_VERSION, mode: DEFAULT_MODE, updatedAt: now };
}
function decode(raw, now, notice) {
  if (raw === undefined) return defaults(now);
  if (Check(SettingsSchema, raw)) return raw;
  notice?.(`caffeinate: invalid settings file ${settingsPath()}`);
  return defaults(now);
}
export class SettingsStore {
  io;
  now;
  constructor(options = {}) {
    this.io = options.io ?? liveIO();
    this.now = options.now ?? Date.now;
  }
  load(notice) {
    try {
      return decode(this.io.read(), this.now(), notice);
    } catch (error) {
      notice?.(error instanceof Error ? error.message : String(error));
      return defaults(this.now());
    }
  }
  save(mode, notice) {
    try {
      const next = this.io.update(() => ({
        version: SETTINGS_VERSION,
        mode,
        updatedAt: this.now(),
      }));
      return decode(next, this.now(), notice);
    } catch (error) {
      notice?.(error instanceof Error ? error.message : String(error));
      throw error;
    }
  }
}
