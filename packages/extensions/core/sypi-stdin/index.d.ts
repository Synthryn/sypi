import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";

export declare const MAX_STDIN_BYTES: number;
export declare const READ_TIMEOUT_MS: number;

export interface StdinStream {
  readonly isTTY?: boolean;
  readonly readableEnded?: boolean;
  on(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  on(event: "end", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  off(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  off(event: "end", listener: () => void): unknown;
  off(event: "error", listener: (error: Error) => void): unknown;
  pause(): unknown;
}

export interface PipedStdin {
  readonly text: string;
  readonly truncated: boolean;
  /**
   * Why the read stopped short of the stream's natural end. Only set when
   * `truncated` is true: "cap" means the byte cap was actually reached,
   * "timeout" means the read window elapsed first — the cap was never hit.
   */
  readonly truncatedReason?: "cap" | "timeout";
}

export interface ReadOptions {
  readonly maxBytes?: number;
  readonly timeoutMs?: number;
}

export declare function readPipedStdin(
  stream: StdinStream,
  options?: ReadOptions,
): Promise<PipedStdin | undefined>;
export declare function formatStdinMessage(
  piped: PipedStdin,
  maxBytes?: number,
  timeoutMs?: number,
): string;
export declare function pipedStdinAllowed(mode: string): boolean;
export declare function ingestStdin(
  api: ExtensionAPI,
  ctx: ExtensionContext,
  stream: StdinStream,
  options?: ReadOptions,
): Promise<boolean>;
export declare function registerStdin(api: ExtensionAPI, stream?: StdinStream): void;
export default function stdinExtension(api: ExtensionAPI): void;
