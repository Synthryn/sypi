export type PushControllerState =
  | "default"
  | "granted"
  | "subscribed"
  | "enabling"
  | "disabling"
  | "reload"
  | "denied"
  | "error"
  | "unsupported";

export interface PushCapability {
  readonly available: boolean;
  readonly permission?: string;
  readonly reason?: string;
}

export interface PushSubscriptionPayload {
  readonly endpoint: string;
  readonly expirationTime: number | null;
  readonly keys: { readonly auth: string; readonly p256dh: string };
}

export interface PushSubscriptionLike {
  readonly endpoint: string;
  readonly toJSON?: () => unknown;
  unsubscribe(): Promise<boolean>;
}

export interface PushManagerLike {
  getSubscription?(): Promise<PushSubscriptionLike | null>;
  subscribe(options: {
    readonly userVisibleOnly: boolean;
    readonly applicationServerKey: Uint8Array;
  }): Promise<PushSubscriptionLike>;
}

export interface PushServiceWorkerContainer {
  readonly ready: Promise<{ readonly pushManager?: PushManagerLike }>;
}

export interface PushNotificationLike {
  readonly permission?: string;
  requestPermission(): Promise<string>;
}

export interface PushRequestOptions {
  readonly method?: string;
  readonly body?: unknown;
}

export interface PushControllerOptions {
  readonly request: (path: string, options?: PushRequestOptions) => Promise<unknown>;
  readonly navigator?: { readonly serviceWorker?: PushServiceWorkerContainer };
  readonly window?: { readonly PushManager?: unknown };
  readonly Notification?: PushNotificationLike;
  readonly vapidPublicKey?: string;
  readonly subscribePath?: string;
  readonly revokePath?: string;
  readonly onChange?: (state: PushControllerStatus) => void;
}

export interface PushControllerStatus {
  readonly status: PushControllerState;
  readonly permission?: string;
  readonly reason?: string;
}

export function detectPushCapabilities(input?: {
  readonly navigator?: { readonly serviceWorker?: PushServiceWorkerContainer };
  readonly window?: { readonly PushManager?: unknown };
  readonly Notification?: PushNotificationLike;
}): PushCapability;

export function createPushController(options: PushControllerOptions): {
  getStatus(): PushControllerStatus;
  refresh(): Promise<PushControllerStatus>;
  enable(): Promise<
    | { readonly ok: true; readonly subscription: PushSubscriptionPayload }
    | { readonly ok: false; readonly reason: string }
  >;
  disable(): Promise<
    { readonly ok: true; readonly local: true } | { readonly ok: false; readonly reason: string }
  >;
  destroy(): void;
};
