export type InstallPlatform = "ios" | "android" | "desktop" | "other";

export type InstallState =
  | "unavailable"
  | "prompt"
  | "prompting"
  | "accepted"
  | "dismissed"
  | "guidance"
  | "installed"
  | "error";

export type ServiceWorkerState =
  | "unsupported"
  | "idle"
  | "registering"
  | "ready"
  | "waiting"
  | "error";

export interface InstallGuidance {
  readonly title: string;
  readonly steps: readonly string[];
}

export interface InstallCapabilities {
  readonly platform: InstallPlatform;
  readonly installed: boolean;
  readonly online: boolean;
  readonly promptSupported: boolean;
  readonly guidance?: InstallGuidance;
}

export interface InstallStatus extends InstallCapabilities {
  readonly installState: InstallState;
  readonly promptAvailable: boolean;
  readonly serviceWorker: ServiceWorkerState;
  readonly serviceWorkerError: string;
  readonly offlineReady: boolean;
  readonly updateReady: boolean;
  readonly updateBlocked: boolean;
}

export interface InstallResult {
  readonly ok: boolean;
  readonly reason: string;
}

export interface InstallControllerOptions {
  readonly document?: {
    readonly defaultView?: Record<string, unknown>;
    readonly baseURI?: string;
  };
  readonly navigator?: {
    readonly userAgent?: string;
    readonly userAgentData?: { readonly platform?: string };
    readonly platform?: string;
    readonly maxTouchPoints?: number;
    readonly standalone?: boolean;
    readonly onLine?: boolean;
    readonly serviceWorker?: ServiceWorkerContainer;
  };
  readonly window?: Record<string, unknown>;
  readonly serviceWorker?: ServiceWorkerContainer;
  readonly registration?: ServiceWorkerRegistration;
  readonly serviceWorkerUrl?: string;
  readonly register?: boolean;
  readonly hasPendingWork?: () => boolean;
  readonly onChange?: (status: InstallStatus) => void;
}

export interface InstallController {
  readonly ready: Promise<ServiceWorkerRegistration | undefined>;
  install(): Promise<InstallResult>;
  activateUpdate(): Promise<InstallResult>;
  register(): Promise<ServiceWorkerRegistration | undefined>;
  getStatus(): InstallStatus;
  subscribe(listener: (status: InstallStatus) => void): () => boolean;
  destroy(): void;
}

export function getInstallGuidance(platform: InstallPlatform): InstallGuidance | undefined;
export function detectInstallCapabilities(options?: InstallControllerOptions): InstallCapabilities;
export function createInstallController(options?: InstallControllerOptions): InstallController;
export default createInstallController;
