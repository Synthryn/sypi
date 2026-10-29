import { expect, it } from "vitest";
import { originalCaptureNote } from "./original-capture.ts";

it("keeps capture completeness separate from preview and final range completeness", () => {
  const capture = { captureStatus: "partial", storageLimitBytes: 65536 };
  const note = "Capture interrupted or limited; storage limit 64 KiB per stream.";
  expect(originalCaptureNote({ status: "available", truncated: true, ...capture })).toBe(note);
  expect(
    originalCaptureNote({ status: "available", partial: false, final: true, ...capture }, note),
  ).toBe(note);
  expect(originalCaptureNote({ status: "expired", ...capture })).toBe(note);
  expect(originalCaptureNote({ status: "expired" }, note)).toBe(note);
  expect(originalCaptureNote({ status: "pinned" }, note)).toBe(note);
  expect(originalCaptureNote({ status: "unavailable" }, note)).toBe("");
  expect(originalCaptureNote({ status: "available", truncated: true }, note)).toBe("");
  expect(originalCaptureNote({ status: "available", partial: false, final: true })).toBe("");
  expect(originalCaptureNote({ status: "expired" })).toBe("");
});
