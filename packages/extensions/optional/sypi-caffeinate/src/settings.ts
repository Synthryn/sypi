import { join } from "node:path";
import { type Static, Type } from "typebox";
import { Check } from "typebox/value";
import {
  extensionStateDir,
  readAtomicStateObject,
  updateAtomicStateObject,
  type JsonObject,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { CaffeinateMode } from "./types.ts";

export const SETTINGS_VERSION = 1;
export const DEFAULT_MODE: CaffeinateMode = "display";

const SettingsSchema = Type.Object({
  version: Type.Literal(SETTINGS_VERSION),
  mode: Type.Union([Type.Literal("sleep"), Type.Literal("display")]),
  updatedAt: Type.Number(),
});

export type CaffeinateSettings = Static<typeof SettingsSchema>;

interface SettingsIO {
  readonly read: () => JsonObject | undefined;
  readonly update: (mutate: (current: JsonObject | undefined) => JsonObject) => JsonObject;
}

export interface SettingsStoreOptions {
  readonly io?: SettingsIO;
  readonly now?: () => number;
}

export type SettingsNotice = (message: string) => void;

export function settingsPath(): string {
  return join(extensionStateDir("caffeinate"), "settings.json");
}

function liveIO(): SettingsIO {
  return {
    read: () => readAtomicStateObject(settingsPath()),
    update: (mutate) => updateAtomicStateObject(settingsPath(), mutate),
  };
}

function defaults(now: number): CaffeinateSettings {
  return { version: SETTINGS_VERSION, mode: DEFAULT_MODE, updatedAt: now };
}

function decode(
  raw: JsonObject | undefined,
  now: number,
  notice?: SettingsNotice,
): CaffeinateSettings {
  if (raw === undefined) return defaults(now);
  if (Check(SettingsSchema, raw)) return raw as CaffeinateSettings;
  notice?.(`caffeinate: invalid settings file ${settingsPath()}`);
  return defaults(now);
}

export class SettingsStore {
  private readonly io: SettingsIO;
  private readonly now: () => number;

  constructor(options: SettingsStoreOptions = {}) {
    this.io = options.io ?? liveIO();
    this.now = options.now ?? Date.now;
  }

  load(notice?: SettingsNotice): CaffeinateSettings {
    try {
      return decode(this.io.read(), this.now(), notice);
    } catch (error) {
      notice?.(error instanceof Error ? error.message : String(error));
      return defaults(this.now());
    }
  }

  save(mode: CaffeinateMode, notice?: SettingsNotice): CaffeinateSettings {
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
