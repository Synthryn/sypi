import type { TransferSource } from "./profile-transfer.ts";

const UNAVAILABLE = "this runtime does not transfer profiles";

/** Kept apart from `profile-transfer.ts`, whose file readers load modules the first screen does not need. */
export function unavailableTransfer(): TransferSource {
  const refused = (): Promise<{ ok: false; reason: string }> =>
    Promise.resolve({ ok: false, reason: UNAVAILABLE });
  return {
    exportPreview: refused,
    previewImport: refused,
    scanSources: refused,
    previewItems: refused,
    confirmImport: refused,
  };
}
