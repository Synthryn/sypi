import {
  CustomSurface as NativeCustomSurface,
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIStyle,
} from "@sytui/jsx";
import { cells, mergeLayout, withRole } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { Text } from "./controls.ts";

/** Neutral protocol understood by a host-owned media renderer. */
export const MEDIA_SURFACE_PROTOCOL = "sytui.media/0.1";

/** Maximum encoded payload accepted at the public media boundary. */
export const MAX_MEDIA_PAYLOAD_BYTES = 4 * 1024 * 1024;
/** Maximum decoded pixel count a host decoder may be asked to materialize. */
export const MAX_MEDIA_DECODE_PIXELS = 4 * 1024 * 1024;
/** Maximum terminal-cell bound for one media surface edge. */
export const MAX_MEDIA_DIMENSION = 512;
/** Maximum terminal-cell area for one media surface. */
export const MAX_MEDIA_SURFACE_CELLS = 512 * 512;
/** Maximum number of host release attempts for one media lease. */
export const MAX_MEDIA_RELEASE_ATTEMPTS = 3;

const MAX_MEDIA_ENCODED_LENGTH = Math.ceil((MAX_MEDIA_PAYLOAD_BYTES * 4) / 3) + 4;
const MEDIA_MIME_TYPES = Object.freeze([
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
] as const);

export type MediaMimeType = (typeof MEDIA_MIME_TYPES)[number];

/** A bounded, transport-neutral image payload. It is never an ANSI string. */
export interface MediaSource {
  readonly mimeType: MediaMimeType;
  /** Standard base64 without whitespace or data-URI prefixes. */
  readonly data: string;
}

/** Explicit terminal-cell bounds reserved for a media surface. */
export interface MediaBounds {
  readonly columns: number;
  readonly rows: number;
}

/** Host decoder limits handed off with every media request. */
export interface MediaDecodeLimits {
  readonly maxPayloadBytes: number;
  readonly maxPixels: number;
}

/**
 * The host-owned identity a media lease is valid for. A lease is never
 * portable between source revisions, bounds, protocol revisions, or session
 * generations.
 */
export interface MediaLeaseBinding {
  readonly source: MediaSource;
  readonly bounds: MediaBounds;
  readonly generation: string;
  readonly protocol: typeof MEDIA_SURFACE_PROTOCOL;
}

/** Capabilities are supplied by the owning host; absence is fail-closed. */
export interface MediaCapabilities {
  readonly images: boolean;
  readonly maxPayloadBytes?: number;
  readonly maxPixels?: number;
}

/** Request passed to a host-owned decoder without exposing its wire protocol. */
export interface MediaRequest {
  readonly source: MediaSource;
  readonly bounds: MediaBounds;
  readonly limits: MediaDecodeLimits;
  readonly generation: string;
  readonly protocol: typeof MEDIA_SURFACE_PROTOCOL;
}

/** Opaque host lease; the host owns protocol encoding and decoder resources. */
export interface MediaHostLease {
  readonly id: string;
  /** Optional host echo used to reject a lease issued for another protocol. */
  readonly protocol?: string;
  release(): void;
}

/** A release-once lease retained by a media host handoff. */
export interface MediaLease {
  readonly id: string;
  readonly active: boolean;
  /** Present only on leases returned by the capability handoff. */
  readonly binding?: MediaLeaseBinding;
  /** Release state, exposed for deterministic lifecycle diagnostics. */
  readonly releaseState?: MediaLeaseReleaseState;
  /** Number of host release calls made for this lease. */
  readonly releaseAttempts?: number;
  release(): void;
}

export type MediaLeaseReleaseState = "active" | "release-failed" | "release-terminal" | "released";

export interface MediaLeaseReleaseReceipt {
  readonly id: string;
  readonly attempts: number;
  readonly state: "release-failed" | "release-terminal";
  readonly error: Error;
}

export interface MediaDisposalReceipt {
  readonly released: readonly string[];
  readonly unresolved: readonly MediaLeaseReleaseReceipt[];
}

/** Cleanup failure retaining the host leases that still need recovery. */
export class MediaCleanupError extends AggregateError {
  readonly receipt: MediaDisposalReceipt;
  readonly unresolved: readonly MediaLeaseReleaseReceipt[];

  constructor(failures: readonly unknown[], receipt: MediaDisposalReceipt) {
    super(failures, "media host cleanup failed");
    this.name = "MediaCleanupError";
    this.receipt = receipt;
    this.unresolved = receipt.unresolved;
  }
}

export interface MediaCapabilityHandoffOptions {
  readonly capabilities: MediaCapabilities;
  acquire(request: MediaRequest): MediaHostLease | null;
}

/**
 * Bridges a host's capability witness to UI media without allowing the UI
 * package to emit Kitty, Sixel, or any other terminal wire bytes. Every lease
 * is tracked and released exactly once when either the caller or the handoff
 * is disposed.
 */
export interface MediaCapabilityHandoff {
  readonly capabilities: MediaCapabilities;
  acquire(source: MediaSource, bounds: MediaBounds, generation?: string): MediaLease | null;
  dispose(): void;
}

export interface MediaProps extends UICommonProps {
  /** Accessible alternative text; it is also the no-media visual fallback. */
  readonly alt: string;
  readonly source?: MediaSource;
  /** Bounds are mandatory in the type contract and checked again at runtime. */
  readonly bounds: MediaBounds;
  readonly capabilities?: MediaCapabilities;
  /** Session generation used to validate the host-issued lease. */
  readonly generation?: string;
  /** Optional host lease. Inactive leases always render the text fallback. */
  readonly lease?: MediaLease;
  readonly fallback?: string;
}

/** Alias kept for callers that name the visual surface by its image role. */
export type ImageProps = MediaProps;

export class MediaInputError extends Error {
  readonly code:
    | "invalid-media-bounds"
    | "invalid-media-lease"
    | "invalid-media-mime"
    | "invalid-media-payload"
    | "media-payload-too-large";
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: MediaInputError["code"], expected: string, received: string, remedy: string) {
    const safeReceived = safeDiagnostic(received);
    super(`media ${code}: ${safeReceived}`);
    this.name = "MediaInputError";
    this.code = code;
    this.expected = expected;
    this.received = safeReceived;
    this.remedy = remedy;
  }
}

/** Normalizes and validates a source before handing it to a decoder. */
export function createMediaSource(input: MediaSource): MediaSource {
  const mimeType = input?.mimeType;
  if (!isMediaMimeType(mimeType)) {
    throw new MediaInputError(
      "invalid-media-mime",
      "one of the supported image MIME types",
      typeof mimeType === "string" ? mimeType : "unknown",
      "provide a PNG, JPEG, GIF, or WebP source",
    );
  }
  const data = input?.data;
  if (
    typeof data !== "string" ||
    data.length === 0 ||
    data.length > MAX_MEDIA_ENCODED_LENGTH ||
    !isCanonicalBase64(data)
  ) {
    throw new MediaInputError(
      "invalid-media-payload",
      "canonical base64 without whitespace or a data-URI prefix",
      typeof data === "string" ? "malformed base64" : "non-string payload",
      "encode the bounded binary payload as standard base64",
    );
  }
  const bytes = decodedByteLength(data);
  if (bytes > MAX_MEDIA_PAYLOAD_BYTES) {
    throw new MediaInputError(
      "media-payload-too-large",
      `at most ${String(MAX_MEDIA_PAYLOAD_BYTES)} decoded bytes`,
      `${String(bytes)} decoded bytes`,
      "resize or compress the image before passing it to SyTUI",
    );
  }
  return Object.freeze({ data, mimeType });
}

/**
 * Creates a lifecycle-safe handoff for a terminal host. The host callback is
 * the only component allowed to decode or encode a media payload.
 */
export function createMediaCapabilityHandoff(
  options: MediaCapabilityHandoffOptions,
): MediaCapabilityHandoff {
  const capabilities = normalizeCapabilities(options.capabilities);
  const active = new Set<MediaLeaseImpl>();
  let disposed = false;
  return Object.freeze({
    capabilities,
    acquire(source: MediaSource, bounds: MediaBounds, generation?: string): MediaLease | null {
      if (disposed || !capabilities.images) return null;
      if (!isValidGeneration(generation)) return null;
      const request = createMediaRequest(source, bounds, generation, capabilities);
      const hostLease = options.acquire(request);
      if (hostLease === null) return null;
      const invalidLease = new MediaInputError(
        "invalid-media-lease",
        "a host lease for the requested media protocol",
        "malformed media host lease",
        "return a lease with a bounded identifier and the requested protocol",
      );
      if (!isHostLeaseShape(hostLease)) throw invalidLease;
      if (hostLease.protocol !== undefined && hostLease.protocol !== MEDIA_SURFACE_PROTOCOL) {
        try {
          hostLease.release();
        } catch (cause: unknown) {
          throw new Error("invalid media host lease cleanup failed", { cause });
        }
        throw invalidLease;
      }
      if (!isValidLeaseId(hostLease.id)) {
        try {
          hostLease.release();
        } catch (cause: unknown) {
          throw new Error("invalid media host lease cleanup failed", { cause });
        }
        throw invalidLease;
      }
      let lease: MediaLeaseImpl | null = null;
      const binding = Object.freeze({
        source: request.source,
        bounds: request.bounds,
        generation: request.generation,
        protocol: request.protocol,
      });
      lease = new MediaLeaseImpl(hostLease, binding, () => {
        if (lease !== null) active.delete(lease);
      });
      if (!isValidLeaseId(lease.id)) {
        lease.release();
        throw new MediaInputError(
          "invalid-media-lease",
          "a bounded host-owned media lease identifier",
          "malformed media lease identifier",
          "return a stable identifier containing only ASCII identifier characters",
        );
      }
      active.add(lease);
      return lease;
    },
    dispose(): void {
      if (disposed && active.size === 0) return;
      disposed = true;
      const failures: unknown[] = [];
      const released: string[] = [];
      for (const lease of active) {
        try {
          lease.release();
          released.push(lease.id);
        } catch (cause: unknown) {
          failures.push(cause);
        }
      }
      const unresolved = [...active].map((lease) => lease.releaseReceipt()).filter(isReceipt);
      if (failures.length > 0 || unresolved.length > 0) {
        const receipt = Object.freeze({
          released: Object.freeze(released),
          unresolved: Object.freeze(unresolved),
        });
        throw new MediaCleanupError(failures, receipt);
      }
    },
  });
}

/** A capability-gated image surface with a readable text fallback. */
export const Media = (props: MediaProps): UIElement => {
  const {
    children,
    alt,
    source,
    bounds,
    capabilities,
    generation: requestedGeneration,
    lease,
    fallback = alt,
    ...rest
  } = props;
  const safeAlt = boundedAlt(alt);
  const safeBounds = normalizedBounds(bounds);
  const validBounds = hasValidBounds(bounds);
  const normalizedSource =
    source !== undefined && isValidMediaSource(source) ? createMediaSource(source) : undefined;
  const validSource = normalizedSource !== undefined;
  const generation = isValidGeneration(requestedGeneration) ? requestedGeneration : undefined;
  const canRenderMedia =
    validBounds &&
    validSource &&
    normalizedSource !== undefined &&
    withinCapabilities(normalizedSource, capabilities) &&
    capabilities?.images === true &&
    generation !== undefined &&
    lease !== undefined &&
    isMatchingMediaLease(lease, normalizedSource, safeBounds, generation);
  const child = canRenderMedia
    ? NativeCustomSurface({
        ...(lease === undefined ? {} : { id: lease.id }),
        protocol: MEDIA_SURFACE_PROTOCOL,
        alt: safeAlt,
      })
    : Text({ text: boundedAlt(fallback), tone: "muted" });
  const description =
    rest.semantics?.description ?? (canRenderMedia ? "image" : "image unavailable");
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? child : [child, children],
      style: mediaStyle(rest.style, safeBounds),
      semantics: withRole(
        {
          ...rest.semantics,
          description,
          value: rest.semantics?.value ?? safeAlt,
        },
        "region",
        safeAlt,
      ),
    }),
  );
};

/** Image is an explicit alias so both catalogue naming conventions compose. */
export const Image = Media;

class MediaLeaseImpl implements MediaLease {
  readonly id: string;
  readonly binding: MediaLeaseBinding;
  #active = true;
  #releaseState: MediaLeaseReleaseState = "active";
  #releaseAttempts = 0;
  #lastReleaseError: Error | null = null;
  readonly #hostLease: MediaHostLease;
  readonly #onRelease: () => void;

  constructor(hostLease: MediaHostLease, binding: MediaLeaseBinding, onRelease: () => void) {
    this.id = hostLease.id;
    this.binding = binding;
    this.#hostLease = hostLease;
    this.#onRelease = onRelease;
  }

  get active(): boolean {
    return this.#active;
  }

  get releaseState(): MediaLeaseReleaseState {
    return this.#releaseState;
  }

  get releaseAttempts(): number {
    return this.#releaseAttempts;
  }

  releaseReceipt(): MediaLeaseReleaseReceipt | null {
    if (this.#lastReleaseError === null || this.#releaseState === "released") return null;
    return Object.freeze({
      id: this.id,
      attempts: this.#releaseAttempts,
      state:
        this.#releaseState === "release-terminal"
          ? ("release-terminal" as const)
          : "release-failed",
      error: this.#lastReleaseError,
    });
  }

  release(): void {
    if (!this.#active) return;
    if (this.#releaseState === "release-terminal") {
      throw this.#lastReleaseError ?? new Error(`media lease ${this.id} release failed`);
    }
    if (this.#releaseAttempts >= MAX_MEDIA_RELEASE_ATTEMPTS) {
      this.#releaseState = "release-terminal";
      throw this.#lastReleaseError ?? new Error(`media lease ${this.id} release failed`);
    }
    this.#releaseAttempts += 1;
    try {
      this.#hostLease.release();
      this.#releaseState = "released";
      this.#active = false;
      this.#onRelease();
    } catch (cause: unknown) {
      const error = asReleaseError(cause, this.id);
      this.#lastReleaseError = error;
      this.#releaseState =
        this.#releaseAttempts >= MAX_MEDIA_RELEASE_ATTEMPTS ? "release-terminal" : "release-failed";
      throw cause;
    }
  }
}

function isReceipt(value: MediaLeaseReleaseReceipt | null): value is MediaLeaseReleaseReceipt {
  return value !== null;
}

function asReleaseError(cause: unknown, id: string): Error {
  if (cause instanceof Error) return cause;
  return new Error(`media lease ${id} release failed`, { cause });
}

function createMediaRequest(
  source: MediaSource,
  bounds: MediaBounds,
  generation: string,
  capabilities: MediaCapabilities,
): MediaRequest {
  const normalizedSource = createMediaSource(source);
  const safeBounds = requireBounds(bounds);
  const maxPayloadBytes = Math.min(
    MAX_MEDIA_PAYLOAD_BYTES,
    capabilities.maxPayloadBytes ?? MAX_MEDIA_PAYLOAD_BYTES,
  );
  const maxPixels = Math.min(
    MAX_MEDIA_DECODE_PIXELS,
    capabilities.maxPixels ?? MAX_MEDIA_DECODE_PIXELS,
  );
  if (decodedByteLength(normalizedSource.data) > maxPayloadBytes) {
    throw new MediaInputError(
      "media-payload-too-large",
      `at most ${String(maxPayloadBytes)} decoded bytes`,
      "host capability payload limit exceeded",
      "resize or compress the image before handing it to the host",
    );
  }
  return Object.freeze({
    bounds: safeBounds,
    generation,
    limits: Object.freeze({ maxPayloadBytes, maxPixels }),
    protocol: MEDIA_SURFACE_PROTOCOL,
    source: normalizedSource,
  });
}

function normalizeCapabilities(input: MediaCapabilities): MediaCapabilities {
  const maxPayloadBytes = boundedLimit(
    input.maxPayloadBytes,
    MAX_MEDIA_PAYLOAD_BYTES,
    "max payload bytes",
  );
  const maxPixels = boundedLimit(input.maxPixels, MAX_MEDIA_DECODE_PIXELS, "max pixels");
  return Object.freeze({
    images: input.images,
    maxPayloadBytes,
    maxPixels,
  });
}

function normalizedBounds(bounds: MediaBounds): MediaBounds {
  return hasValidBounds(bounds)
    ? Object.freeze({ columns: bounds.columns, rows: bounds.rows })
    : Object.freeze({ columns: 1, rows: 1 });
}

function requireBounds(bounds: MediaBounds): MediaBounds {
  const columns = bounds?.columns;
  const rows = bounds?.rows;
  if (
    !Number.isSafeInteger(columns) ||
    !Number.isSafeInteger(rows) ||
    columns < 1 ||
    rows < 1 ||
    columns > MAX_MEDIA_DIMENSION ||
    rows > MAX_MEDIA_DIMENSION ||
    columns * rows > MAX_MEDIA_SURFACE_CELLS
  ) {
    throw new MediaInputError(
      "invalid-media-bounds",
      `positive integer bounds up to ${String(MAX_MEDIA_DIMENSION)} cells per edge`,
      "invalid media surface bounds",
      "provide explicit bounded terminal-cell dimensions",
    );
  }
  return Object.freeze({ columns, rows });
}

function mediaStyle(style: UIStyle | undefined, bounds: MediaBounds): UIStyle {
  return mergeLayout(style, {
    width: cells(bounds.columns),
    height: cells(bounds.rows),
    overflow: "clip",
  });
}

function isValidMediaSource(source: MediaSource): boolean {
  return (
    source !== null &&
    typeof source === "object" &&
    isMediaMimeType(source.mimeType) &&
    typeof source.data === "string" &&
    source.data.length > 0 &&
    source.data.length <= MAX_MEDIA_ENCODED_LENGTH &&
    isCanonicalBase64(source.data) &&
    decodedByteLength(source.data) <= MAX_MEDIA_PAYLOAD_BYTES
  );
}

function withinCapabilities(
  source: MediaSource,
  capabilities: MediaCapabilities | undefined,
): boolean {
  if (capabilities === undefined || !capabilities.images) return false;
  const maxPayloadBytes = capabilities.maxPayloadBytes;
  return (
    maxPayloadBytes === undefined ||
    (Number.isSafeInteger(maxPayloadBytes) &&
      maxPayloadBytes >= 1 &&
      maxPayloadBytes <= MAX_MEDIA_PAYLOAD_BYTES &&
      decodedByteLength(source.data) <= maxPayloadBytes)
  );
}

function isMatchingMediaLease(
  lease: MediaLease,
  source: MediaSource,
  bounds: MediaBounds,
  generation: string,
): lease is MediaLeaseImpl {
  if (!(lease instanceof MediaLeaseImpl) || !lease.active) return false;
  const binding = lease.binding;
  return (
    binding.protocol === MEDIA_SURFACE_PROTOCOL &&
    binding.generation === generation &&
    binding.source.mimeType === source.mimeType &&
    binding.source.data === source.data &&
    binding.bounds.columns === bounds.columns &&
    binding.bounds.rows === bounds.rows
  );
}

function hasValidBounds(bounds: MediaBounds): boolean {
  const columns = bounds?.columns;
  const rows = bounds?.rows;
  return (
    Number.isSafeInteger(columns) &&
    Number.isSafeInteger(rows) &&
    columns >= 1 &&
    rows >= 1 &&
    columns <= MAX_MEDIA_DIMENSION &&
    rows <= MAX_MEDIA_DIMENSION &&
    columns * rows <= MAX_MEDIA_SURFACE_CELLS
  );
}

function isValidLeaseId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u.test(value);
}

function isHostLeaseShape(value: unknown): value is MediaHostLease {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof Reflect.get(value, "release") === "function"
  );
}

function isValidGeneration(value: unknown): value is string {
  return typeof value === "string" && /^(?:0|[1-9][0-9]{0,19})$/u.test(value);
}

function isCanonicalBase64(value: string): boolean {
  if (value.length === 0 || value.length % 4 !== 0) return false;
  let padding = 0;
  for (let index = value.length - 1; index >= 0 && value[index] === "="; index -= 1) {
    padding += 1;
  }
  if (padding > 2) return false;
  const contentLength = value.length - padding;
  for (let index = 0; index < contentLength; index += 1) {
    const code = value.charCodeAt(index);
    const valid =
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      code === 0x2b ||
      code === 0x2f;
    if (!valid) return false;
  }
  return true;
}

function isMediaMimeType(value: unknown): value is MediaMimeType {
  return typeof value === "string" && (MEDIA_MIME_TYPES as readonly string[]).includes(value);
}

function decodedByteLength(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

function boundedAlt(value: string): string {
  if (typeof value !== "string" || value.length === 0) return "image";
  const clipped = value.length <= 16_384 ? value : value.slice(0, 16_381) + "...";
  const safe = clipped.replace(/\p{Cc}/gu, "");
  return safe.length === 0 ? "image" : safe;
}

function safeDiagnostic(value: string): string {
  const safe = value.replace(/\p{Cc}/gu, "");
  return safe.length <= 256 ? safe : `${safe.slice(0, 253)}...`;
}

function boundedLimit(value: number | undefined, maximum: number, name: string): number {
  if (value === undefined) return maximum;
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new MediaInputError(
      "invalid-media-payload",
      `a positive integer ${name} no greater than ${String(maximum)}`,
      String(value),
      `provide a bounded ${name} capability`,
    );
  }
  return value;
}
