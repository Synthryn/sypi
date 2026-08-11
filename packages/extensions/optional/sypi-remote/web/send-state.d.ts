export interface SendState {
  readonly localMessageKey?: string;
  readonly content?: string;
  readonly baselineIds?: ReadonlySet<string>;
  readonly sequence?: number;
  status: string;
  remoteMessageKey?: string;
  assistantMessageKey?: string;
  unread?: boolean;
  errorMessage?: string;
  attachments?: readonly {
    readonly name: string;
    readonly mediaType: string;
    readonly data: string;
  }[];
  draftRestored?: boolean;
}

interface MessageFailureInput {
  readonly errorMessage?: string;
  readonly stopReason?: string;
}

export interface RemoteMessage {
  readonly messageKey: string;
  readonly role: "assistant" | "user";
  readonly text: string;
  readonly transient?: boolean;
  readonly errorMessage?: string;
  readonly stopReason?: string;
}

interface StreamMessage {
  readonly role?: string;
  readonly content?: unknown;
  readonly stopReason?: string;
  readonly errorMessage?: string;
}

interface PersistedStreamEntry {
  readonly type?: string;
  readonly id?: string;
  readonly message?: StreamMessage & { readonly id?: string };
}

export interface MessageFailure {
  readonly detail: string;
  readonly action: string;
}

export function failureForMessage(message: MessageFailureInput): MessageFailure | undefined;
export function consumeFailedSendDraft(send: SendState):
  | {
      readonly content: string;
      readonly attachments: readonly {
        readonly name: string;
        readonly mediaType: string;
        readonly data: string;
      }[];
    }
  | undefined;
export function clearAcceptedSendAttachments(
  send: SendState,
  session: { attachments: unknown[] },
  controller: { clear?(): void } | undefined,
): boolean;
export function terminalFailureEventKey(
  eventMessages: ReadonlyMap<string, MessageFailureInput>,
  sendStates: ReadonlyMap<string, SendState>,
  message: MessageFailureInput,
  fallbackKey: string,
): string | undefined;
export function overlayEventMessages<TMessage>(
  rows: TMessage[],
  eventMessages: ReadonlyMap<string, TMessage>,
  toRow: (messageKey: string, event: TMessage) => TMessage,
): TMessage[];
export function matchesPersistedStreamMessage(
  streamMessage: StreamMessage | null | undefined,
  entry: PersistedStreamEntry | null | undefined,
  baselineIds?: ReadonlySet<string>,
): boolean;
export function reconcileSendStates(
  sendStates: Map<string, SendState>,
  remote: readonly RemoteMessage[],
): void;
