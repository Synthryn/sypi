import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { copySafeLink, readPairingToken, scrubPairingUrl } from "./web/onboarding.js";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const application = readFileSync(new URL("./web/onboarding.js", import.meta.url), "utf8");
const styles = readFileSync(new URL("./web/onboarding.css", import.meta.url), "utf8");

describe("remote onboarding controller", () => {
  it("ingests a ticket and scrubs it before a link can be copied", async () => {
    const pairingUrl = "https://remote.example/sypi/#pair=abcdefghijklmnopqrstuvwxyz123456";
    expect(readPairingToken(pairingUrl)).toBe("abcdefghijklmnopqrstuvwxyz123456");
    expect(scrubPairingUrl(pairingUrl)).toBe("/sypi/");

    let copied = "";
    await copySafeLink(
      {
        writeText: async (value: string) => {
          copied = value;
        },
      },
      pairingUrl,
    );
    expect(copied).toBe("/sypi/");
    expect(copied).not.toContain("pair");
  });

  it("exposes a narrow mount and safe URL helpers", () => {
    expect(application).toContain("export function mountOnboarding");
    expect(application).toContain("export function readPairingToken");
    expect(application).toContain("export function scrubPairingUrl");
    expect(application).toContain("export async function copySafeLink");
    expect(application).toContain("historyValue.replaceState");
    expect(application).toContain("ticket: token");
    expect(application).not.toContain("localStorage");
  });

  it("covers pairing, install, and recovery states without exposing ticket text", () => {
    for (const state of ["pairing", "offline", "retry", "revoked", "paired"]) {
      expect(application).toContain(`status === "${state}"`);
    }
    expect(application).toContain("beforeinstallprompt");
    expect(application).toContain("iPhone or iPad");
    expect(application).toContain("Android");
    expect(application).toContain("No account or API key is required");
    expect(application).not.toContain("console.");
  });

  it("keeps onboarding controls accessible and calm on narrow screens", () => {
    expect(styles).toContain("min-height: 48px");
    expect(styles).toContain("@media (max-width: 560px)");
    expect(styles).toContain("@media (prefers-reduced-motion: reduce)");
    expect(styles).not.toMatch(/gradient/iu);
    expect(styles).not.toMatch(/backdrop-filter/iu);
    expect(styles).not.toMatch(/glass/iu);
    expect(styles).not.toMatch(/box-shadow/iu);
  });

  it("keeps source paths package-local", () => {
    expect(PACKAGE_DIR.endsWith("packages/extensions/optional/sypi-remote/")).toBe(true);
  });
});
