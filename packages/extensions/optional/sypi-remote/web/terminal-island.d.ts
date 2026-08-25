export const MAX_TERMINAL_OUTPUT_BYTES: number;

export class TerminalOutputRing {
  constructor(maxBytes?: number);
  append(value: string): void;
  clear(): void;
  text(): string;
  copyText(limit?: number): string;
  readonly byteLength: number;
}

export function terminalCapability(snapshot: unknown): {
  readonly available: boolean;
  readonly reason?: string;
};
export function terminalCanAcceptInput(
  status: string,
  connected: boolean,
  available: boolean,
): boolean;
export function terminalIsActive(status: string): boolean;
export function terminalStatusLabel(status: string, pty: boolean): string;
