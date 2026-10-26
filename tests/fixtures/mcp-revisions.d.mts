import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";

export function revisionPeer(
  version: string,
  emit: (message: ControlObject) => unknown,
  options?: {
    readonly tools?: () => readonly ControlObject[];
    readonly onToolCall?: (message: ControlObject) => void;
  },
): (message: ControlObject) => void;

export function httpRevisionFixture(version: string): Promise<{
  readonly endpoint: string;
  readonly messages: readonly unknown[];
  close(): Promise<void>;
}>;
