import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { resetToDefaults } from "../src/core/settings-reset.ts";

describe("settings reset", () => {
  it("clears global subagent roster files and preferences", async () => {
    const agentDir = mkdtempSync(join(tmpdir(), "sypi-settings-reset-"));
    const rosterDir = join(agentDir, "subagents", "roster");
    mkdirSync(join(agentDir, "profiles"), { recursive: true });
    mkdirSync(rosterDir, { recursive: true });
    writeFileSync(join(agentDir, "settings.json"), "{}\n");
    writeFileSync(join(agentDir, "keybindings.json"), "{}\n");
    writeFileSync(join(agentDir, "profiles", "custom.json"), "{}\n");
    writeFileSync(join(agentDir, "subagents.json"), "{}\n");
    writeFileSync(join(rosterDir, "planner.md"), "---\nname: planner\n---\nold\n");
    writeFileSync(join(rosterDir, ".seed-hashes.json"), "{}\n");

    const settingsReload = vi.fn<() => Promise<void>>(async (): Promise<void> => {});
    const keybindingsReload = vi.fn<() => void>(() => {});
    const sessionReload = vi.fn<() => Promise<void>>(async (): Promise<void> => {});
    const applyTheme = vi.fn<() => Promise<void>>(async (): Promise<void> => {});

    try {
      await expect(
        resetToDefaults({
          agentDir,
          settingsManager: { reload: settingsReload },
          keybindings: { reload: keybindingsReload },
          session: { reload: sessionReload },
          themeController: { applyFromSettings: applyTheme },
        }),
      ).resolves.toEqual({ ok: true });

      expect(existsSync(join(agentDir, "settings.json"))).toBe(false);
      expect(existsSync(join(agentDir, "keybindings.json"))).toBe(false);
      expect(existsSync(join(agentDir, "subagents.json"))).toBe(false);
      expect(existsSync(join(rosterDir, "planner.md"))).toBe(false);
      expect(existsSync(join(rosterDir, ".seed-hashes.json"))).toBe(false);
      expect(readFileSync(join(agentDir, "state.json"), "utf8")).toContain(
        '"activeProfile": "trusted"',
      );
      expect(settingsReload).toHaveBeenCalledOnce();
      expect(keybindingsReload).toHaveBeenCalledOnce();
      expect(sessionReload).toHaveBeenCalledOnce();
      expect(applyTheme).toHaveBeenCalledOnce();
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });
});
