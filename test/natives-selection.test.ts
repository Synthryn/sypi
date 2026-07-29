/**
 * selectNative: the settle-once seam between a probe and its declared
 * fallback. Probes here stay on loopback or opt-out paths, so the suite
 * touches no real credential store and no network.
 */
import { afterEach, describe, expect, it } from "vitest";
import { resetNativeSelections, selectNative } from "../core/natives.ts";

describe("core/natives selection", () => {
  afterEach(() => {
    resetNativeSelections();
  });

  it("selects the real path when the probe passes", async () => {
    const selection = await selectNative("mysql2");
    expect(selection.available).toBe(true);
    expect(selection.probe.status).toBe("ok");
    expect(selection.notice).toBeUndefined();
  });

  it("selects the fallback with the declared notice when the probe degrades", async () => {
    // The file backend is the probe's own opt-out: deterministic degradation
    // with no OS credential store touched.
    const previous = process.env["SYPI_CREDENTIAL_STORE"];
    process.env["SYPI_CREDENTIAL_STORE"] = "file";
    try {
      const selection = await selectNative("keyring");
      expect(selection.available).toBe(false);
      expect(selection.probe.status).toBe("degraded");
      expect(selection.notice).toBe(
        "natives: passwords in the OS credential store unavailable - " +
          "connections that need a stored password refuse, and say why",
      );
    } finally {
      if (previous === undefined) delete process.env["SYPI_CREDENTIAL_STORE"];
      else process.env["SYPI_CREDENTIAL_STORE"] = previous;
    }
  });

  it("settles once per dependency and re-probes only after a reset", async () => {
    const first = selectNative("mysql2");
    expect(selectNative("mysql2")).toBe(first);
    await first;
    resetNativeSelections();
    const second = selectNative("mysql2");
    expect(second).not.toBe(first);
    await second;
  });

  it("refuses an unregistered id", () => {
    expect(() => selectNative("no-such-dependency")).toThrow(/no native dependency/u);
  });
});
