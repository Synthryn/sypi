import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { extensionEnabled, lazyExtension } from "../../core/lazy.ts";
import { createHarness } from "../harness.ts";

/** Write a profile file under the harness home. */
function writeProfileFile(home: string, name: string, body: unknown): void {
  const dir = join(home, "sypi", "profiles");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.json`), JSON.stringify(body));
}

function setActive(home: string, name: string): void {
  const dir = join(home, "sypi");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "state.json"), JSON.stringify({ activeProfile: name }));
}

describe("core/lazy", () => {
  it("defaults to enabled: no state, no profile, no gate", () => {
    const h = createHarness();
    expect(extensionEnabled("sypi-web", h.cwd)).toBe(true);
    writeProfileFile(h.home, "personal", {});
    expect(extensionEnabled("sypi-web", h.cwd)).toBe(true);
    writeProfileFile(h.home, "personal", { extensions: {} });
    expect(extensionEnabled("sypi-web", h.cwd)).toBe(true);
  });

  it("honors a disabled blacklist and an enabled whitelist", () => {
    const h = createHarness();
    writeProfileFile(h.home, "personal", { extensions: { disabled: ["sypi-web"] } });
    expect(extensionEnabled("sypi-web", h.cwd)).toBe(false);
    expect(extensionEnabled("sypi-mcp", h.cwd)).toBe(true);

    writeProfileFile(h.home, "personal", { extensions: { enabled: ["sypi-mcp"] } });
    expect(extensionEnabled("sypi-mcp", h.cwd)).toBe(true);
    expect(extensionEnabled("sypi-web", h.cwd)).toBe(false);
  });

  it("reads the active profile from state.json", () => {
    const h = createHarness();
    setActive(h.home, "work");
    writeProfileFile(h.home, "work", { extensions: { disabled: ["sypi-web"] } });
    expect(extensionEnabled("sypi-web", h.cwd)).toBe(false);
  });

  it("a project .pi/sypi/profile pin overrides state.json", () => {
    const h = createHarness();
    setActive(h.home, "personal");
    writeProfileFile(h.home, "personal", {});
    writeProfileFile(h.home, "pinned", { extensions: { disabled: ["sypi-web"] } });
    const overrideDir = join(h.cwd, ".pi", "sypi");
    mkdirSync(overrideDir, { recursive: true });
    writeFileSync(join(overrideDir, "profile"), "pinned\n");
    expect(extensionEnabled("sypi-web", h.cwd)).toBe(false);
  });

  it("fails open on malformed state, profile, or gate", () => {
    const h = createHarness();
    mkdirSync(join(h.home, "sypi"), { recursive: true });
    writeFileSync(join(h.home, "sypi", "state.json"), "{ truncated");
    expect(extensionEnabled("sypi-web", h.cwd)).toBe(true);

    setActive(h.home, "personal");
    const profilePath = join(h.home, "sypi", "profiles", "personal.json");
    mkdirSync(join(h.home, "sypi", "profiles"), { recursive: true });
    writeFileSync(profilePath, "not json");
    expect(extensionEnabled("sypi-web", h.cwd)).toBe(true);

    writeProfileFile(h.home, "personal", { extensions: { disabled: "sypi-web" } });
    expect(extensionEnabled("sypi-web", h.cwd)).toBe(true);
    writeProfileFile(h.home, "personal", { extensions: { disabled: [42] } });
    expect(extensionEnabled("sypi-web", h.cwd)).toBe(true);
  });

  it("never gates sypi-profile", () => {
    const h = createHarness();
    writeProfileFile(h.home, "personal", { extensions: { enabled: [] } });
    expect(extensionEnabled("sypi-profile", h.cwd)).toBe(true);
    expect(extensionEnabled("sypi-web", h.cwd)).toBe(false);
  });

  it("lazyExtension skips the import thunk when disabled, activates when enabled", async () => {
    const h = createHarness();
    const cwd = process.cwd();
    process.chdir(h.cwd);
    try {
      const pi = {} as unknown as ExtensionAPI;
      const calls: string[] = [];
      const load = () => {
        calls.push("import");
        return Promise.resolve({
          default: (): void => {
            calls.push("activate");
          },
        });
      };

      writeProfileFile(h.home, "personal", { extensions: { disabled: ["sypi-web"] } });
      await lazyExtension(pi, "sypi-web", load);
      expect(calls).toEqual([]);

      writeProfileFile(h.home, "personal", {});
      await lazyExtension(pi, "sypi-web", load);
      expect(calls).toEqual(["import", "activate"]);
    } finally {
      process.chdir(cwd);
    }
  });
});
