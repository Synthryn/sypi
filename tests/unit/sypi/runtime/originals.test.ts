import { describe, expect, it } from "vitest";
import { originalsControl } from "../../../../apps/sypi/src/runtime/originals.ts";

const ref = { submissionId: "s", effectId: "e" };
const b64 = (bytes: Buffer): string => bytes.toString("base64");

const peer = (extra: Record<string, unknown> = {}) =>
  ({
    getSessionOriginal: () =>
      Promise.resolve({
        status: "available",
        text: "héllo",
        truncated: true,
        totalBytes: 30000,
        captureStatus: "partial",
        storageLimitBytes: 65536,
      }),
    getSessionOriginalLifetime: () => Promise.resolve({ status: "available", pinned: true }),
    getSessionOriginalRange: () => Promise.resolve({ status: "unavailable" }),
    pinSessionOriginal: () => Promise.resolve({ status: "pinned" }),
    getOriginalRetentionSettings: () => Promise.resolve({ revision: 3, retentionDays: 14 }),
    setOriginalRetentionSettings: () =>
      Promise.resolve({ status: "conflict", revision: 4, retentionDays: 20 }),
    ...extra,
  }) as never;

describe("originals control", () => {
  it("is absent unless the peer implements every call", () => {
    expect(originalsControl(peer({ pinSessionOriginal: undefined }))).toBeUndefined();
  });

  it("reads a truncated original with its capture completeness and pin state", async () => {
    expect(await originalsControl(peer())?.read(ref)).toEqual({
      status: "available",
      text: "héllo",
      truncated: true,
      totalBytes: 30000,
      capture: { partial: true, limitBytes: 65536 },
      pinned: true,
    });
  });

  it("reports an expired or missing original without text", async () => {
    const expired = originalsControl(
      peer({ getSessionOriginal: () => Promise.resolve({ status: "expired" }) }),
    );
    expect(await expired?.read(ref)).toEqual({ status: "expired", capture: undefined });
    const gone = originalsControl(
      peer({ getSessionOriginal: () => Promise.resolve({ status: "unavailable" }) }),
    );
    expect(await gone?.read(ref)).toEqual({ status: "unavailable", capture: undefined });
  });

  it("reconstructs a window's UTF-8 and falls back to base64 when it splits a character", async () => {
    const whole = Buffer.from("aé", "utf8");
    const window = (bytes: Buffer) =>
      originalsControl(
        peer({
          getSessionOriginalRange: () =>
            Promise.resolve({
              status: "available",
              base64: b64(bytes),
              byteLength: bytes.length,
            }),
        }),
      )?.window(ref, 0, bytes.length);
    expect(await window(whole)).toMatchObject({ text: "aé", byteLength: 3 });
    const split = await window(whole.subarray(0, 2));
    expect(split).toMatchObject({ text: undefined, base64: b64(whole.subarray(0, 2)) });
  });

  it("maps pin results and retention saves", async () => {
    const control = originalsControl(
      peer({ pinSessionOriginal: () => Promise.resolve({ status: "unavailable" }) }),
    );
    expect(await control?.pin(ref, true)).toBe("unavailable");
    expect(await originalsControl(peer())?.pin(ref, true)).toBe("pinned");
    expect(await originalsControl(peer())?.retention()).toEqual({ revision: 3, days: 14 });
    expect(await originalsControl(peer())?.setRetention(3, 20)).toEqual({
      status: "conflict",
      revision: 4,
      days: 20,
    });
  });
});
