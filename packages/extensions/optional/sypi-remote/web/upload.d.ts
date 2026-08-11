export type UploadKind = "photo" | "camera" | "file";

export interface UploadLimits {
  readonly maxCount: number;
  readonly maxInputBytes: number;
  readonly maxPayloadBytes: number;
  readonly maxEncodedBytes: number;
}

export interface UploadAvailability {
  readonly attachments: boolean;
  readonly photo: boolean;
  readonly camera: boolean;
  readonly file: boolean;
  readonly reason?: string;
}

/**
 * The payload fields intentionally match the existing authenticated
 * `/api/messages` attachment fields. The controller does not send it; the
 * host integration owns the request and may reject it when that capability is
 * unavailable.
 */
export interface UploadAttachment {
  readonly name: string;
  readonly mediaType: string;
  readonly data: string;
}

export type UploadItemStatus = "reading" | "ready" | "error";

export interface UploadItem {
  readonly id: string;
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
  readonly kind: UploadKind;
  readonly status: UploadItemStatus;
  readonly progress: number;
  readonly previewUrl?: string;
  readonly error?: string;
}

export interface UploadChange {
  readonly reason: "ready" | "removed" | "cleared" | "restored";
  readonly attachments: readonly UploadAttachment[];
  readonly items: readonly UploadItem[];
  readonly controller: UploadController;
}

export interface UploadStatus {
  readonly message: string;
  readonly kind: "info" | "warning" | "error";
  readonly controller: UploadController;
}

export interface UploadReaderFile {
  readonly name: string;
  readonly type: string;
  readonly size: number;
}

export type UploadReaderResult = UploadAttachment | string;

export interface UploadSelectionResult {
  readonly ok: boolean;
  readonly reason?: "unavailable" | "empty" | "count" | "rejected" | "read" | "not-retryable";
  readonly message?: string;
  readonly attachments: readonly UploadAttachment[];
  readonly rejected: readonly { readonly name: string; readonly reason: string }[];
}

export interface UploadControllerOptions {
  readonly document?: {
    readonly createElement: (tag: string) => unknown;
    readonly defaultView?: { readonly CustomEvent?: unknown };
  };
  readonly url?: {
    createObjectURL(value: unknown): string;
    revokeObjectURL(value: string): void;
  };
  readonly fileReader?: new () => {
    result: unknown;
    error?: unknown;
    addEventListener(name: string, handler: (event: unknown) => void): void;
    readAsDataURL(value: unknown): void;
    abort?(): void;
  };
  readonly imageConstructor?: new () => {
    naturalWidth: number;
    naturalHeight: number;
    src: string;
    addEventListener(name: string, handler: () => void): void;
  };
  readonly fileConstructor?: new (
    parts: readonly unknown[],
    name: string,
    options: { type: string },
  ) => unknown;
  readonly available?: boolean | Partial<UploadAvailability>;
  readonly availability?: boolean | Partial<UploadAvailability>;
  readonly accepts?: Partial<Record<UploadKind, string | readonly string[]>>;
  readonly limits?: Partial<UploadLimits>;
  readonly focusTarget?: (context: {
    readonly reason: "remove" | "retry";
  }) => { focus(options?: { readonly preventScroll?: boolean }): void } | undefined;
  readonly readFile?: (
    file: UploadReaderFile,
    report: (progress: number) => void,
  ) => Promise<UploadReaderResult>;
  readonly onChange?: (change: UploadChange) => void | Promise<void>;
  readonly onAttachments?: (
    attachments: readonly UploadAttachment[],
    change: UploadChange,
  ) => void | Promise<void>;
  readonly onStatus?: (status: UploadStatus) => void;
}

export interface UploadController {
  mount(target: { replaceChildren(...children: unknown[]): void }): UploadController;
  unmount(): void;
  destroy(): void;
  open(kind: UploadKind | "photos" | "files"): {
    readonly ok: boolean;
    readonly reason?: string;
    readonly kind?: UploadKind;
    readonly message?: string;
  };
  select(
    kind: UploadKind | "photos" | "files",
    files: Iterable<UploadReaderFile>,
  ): Promise<UploadSelectionResult>;
  remove(id: string | undefined): boolean;
  retry(id: string | undefined): Promise<UploadSelectionResult>;
  clear(): void;
  restore(attachments: readonly UploadAttachment[]): boolean;
  setAvailability(value: boolean | Partial<UploadAvailability>): UploadAvailability;
  getState(): {
    readonly availability: UploadAvailability;
    readonly items: readonly UploadItem[];
    readonly attachments: readonly UploadAttachment[];
    readonly limits: UploadLimits;
  };
  getAttachments(): readonly UploadAttachment[];
}

export const UPLOAD_LIMITS: UploadLimits;
export const DEFAULT_UPLOAD_ACCEPT: Readonly<Record<UploadKind, string>>;
export function canonicalUploadKind(value: unknown): UploadKind | undefined;
export function uploadAccept(
  kind: UploadKind | "photos" | "files",
  accepts?: Partial<Record<UploadKind, string | readonly string[]>>,
): string;
export function uploadFileAccepted(
  file: UploadReaderFile,
  kind: UploadKind | "photos" | "files",
  accepts?: Partial<Record<UploadKind, string | readonly string[]>>,
): boolean;
export function formatUploadBytes(value: unknown): string;
export function createUploadController(options?: UploadControllerOptions): UploadController;
export default createUploadController;
