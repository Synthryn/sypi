import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";

export interface RevisionPeerOptions {
  readonly capabilities?: ControlObject;
  readonly contextReply?: (message: ControlObject) => ControlObject | undefined;
  readonly tools?: () => readonly ControlObject[];
  readonly onToolCall?: (message: ControlObject) => void;
  readonly supportedVersions?: readonly string[];
  readonly omitResultType?: boolean;
  readonly toolResultType?: string | null;
  readonly requireClientInfo?: boolean;
  readonly instructions?: string;
}

export function revisionPeer(
  version: string,
  emit: (message: ControlObject) => unknown,
  options?: RevisionPeerOptions,
): (message: ControlObject) => void;

export function httpRevisionFixture(
  version: string,
  options?: RevisionPeerOptions,
): Promise<{
  readonly endpoint: string;
  readonly messages: readonly unknown[];
  readonly listeners: number;
  waitForListeners(count: number): Promise<void>;
  notify(method: string, params?: ControlObject): void;
  close(): Promise<void>;
}>;
