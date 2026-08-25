/** A host-installed provider for settled native fallback choices. */
export interface NativeSelectionStatus {
  readonly id: string;
  readonly layer: string;
}

export type NativeSelectionStatusProvider = () => readonly NativeSelectionStatus[];

const NATIVE_SELECTION_STATUS_PROVIDER = Symbol.for("sypi.native-selection-status-provider");

type GlobalRegistry = typeof globalThis & Record<symbol, unknown>;

function registry(): GlobalRegistry {
  return globalThis as GlobalRegistry;
}

/** Install the host's settled-only report provider. Undefined clears it for a fresh runtime. */
export function setNativeSelectionStatusProvider(
  provider: NativeSelectionStatusProvider | undefined,
): void {
  registry()[NATIVE_SELECTION_STATUS_PROVIDER] = provider;
}

/** Read selections already made by the host. This never starts a native probe. */
export function nativeSelectionStatuses(): readonly NativeSelectionStatus[] {
  const provider = registry()[NATIVE_SELECTION_STATUS_PROVIDER];
  return typeof provider === "function" ? (provider as NativeSelectionStatusProvider)() : [];
}
