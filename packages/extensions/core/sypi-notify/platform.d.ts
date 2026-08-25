export interface Notification {
  readonly title: string;
  readonly body: string;
  readonly tmuxPane?: string;
}

export interface NotifyCommand {
  readonly command: string;
  readonly args: readonly string[];
}

export function sanitizeLine(text: string, max?: number): string;
export function localNotifyCandidates(
  platform: string,
  notification: Notification,
): NotifyCommand[];
export function formatDuration(milliseconds: number): string;
