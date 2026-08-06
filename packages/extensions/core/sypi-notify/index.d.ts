import type { Notification } from "./platform.js";

export interface NotifyExtensionContext {
  readonly hasUI: boolean;
  readonly cwd: string;
  readonly ui: {
    notify(message: string, level?: "warning" | "error" | "info"): void;
  };
  readScopedSettings(name: string): Readonly<Record<string, unknown>> | undefined;
}

export interface NotifyExtensionAPI {
  on(event: "turn_start", handler: (event: { readonly turnIndex: number }) => void): void;
  on(
    event: "turn_end",
    handler: (
      event: { readonly turnIndex: number },
      ctx: NotifyExtensionContext,
    ) => Promise<void> | void,
  ): void;
  exec(
    command: string,
    args: readonly string[],
    options: { readonly timeout: number },
  ): Promise<{ readonly code: number }>;
}

export interface NotifyOptions {
  readonly now?: () => number;
  readonly platform?: string;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly exec?: (
    command: string,
    args: readonly string[],
    options: { readonly timeout: number },
  ) => Promise<{ readonly code: number }>;
}

export function buildNotification(
  cwd: string,
  elapsedMilliseconds: number,
  environment: Readonly<Record<string, string | undefined>>,
): Notification;
export function registerNotify(api: NotifyExtensionAPI, options?: NotifyOptions): void;
export default function notifyExtension(api: NotifyExtensionAPI): void;
