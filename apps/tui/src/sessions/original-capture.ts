/** Capture completeness is independent of how many stored bytes the view has read. */
export function originalCaptureNote(
  value: Readonly<Record<string, unknown>>,
  previous = "",
): string {
  if (value["status"] === "unavailable") return "";
  if (value["captureStatus"] === "partial") {
    const limit = value["storageLimitBytes"];
    return typeof limit === "number" && Number.isSafeInteger(limit) && limit > 0
      ? `Capture interrupted or limited; storage limit ${limit % 1024 === 0 ? `${limit / 1024} KiB` : `${limit} bytes`} per stream.`
      : "Capture interrupted or limited.";
  }
  return value["status"] === "available" ? "" : previous;
}
