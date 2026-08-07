export interface NotifyConfig {
  readonly enabled: boolean;
  readonly minSeconds: number;
}

export const DEFAULT_CONFIG: Readonly<NotifyConfig>;

export interface NotifyContext {
  readonly ui: {
    notify(message: string, level?: "warning" | "error" | "info"): void;
  };
  readScopedSettings(name: string): Readonly<Record<string, unknown>> | undefined;
}

export function readNotifyConfig(ctx: NotifyContext): NotifyConfig;

export function resetNotifyConfigWarnings(): void;
