import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { profileFieldCatalog } from "../src/core/profile-catalog.ts";
import { readProfileDocument, writeProfileDocument } from "../src/core/profile.ts";
import { profileSettingRows } from "../src/modes/interactive/components/profile-setting-rows.ts";

describe("profile setting rows", () => {
  it("promotes the complete profile registry without losing sibling edits", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "sypi-profile-rows-"));
    mkdirSync(join(agentDir, "profiles"));
    writeProfileDocument(agentDir, "work", {});
    const notices: string[] = [];

    try {
      const rows = profileSettingRows({
        agentDir,
        activeProfile: () => "work",
        onNotice: (message) => notices.push(message),
      });
      expect(rows).toHaveLength(profileFieldCatalog().length);
      expect(rows.find(({ item }) => item.id === "profile:compaction.autoCompact")?.category).toBe(
        "agent",
      );
      expect(rows.find(({ item }) => item.id === "profile:verify.doneGate")?.category).toBe(
        "agent",
      );

      const autoCompact = rows.find(({ item }) => item.id === "profile:compaction.autoCompact");
      const doneGate = rows.find(({ item }) => item.id === "profile:verify.doneGate");
      autoCompact?.item.onChange?.("true");
      doneGate?.item.onChange?.("true");

      expect(readProfileDocument(agentDir, "work")).toMatchObject({
        compaction: { autoCompact: true },
        verify: { doneGate: true },
      });
      expect(readFileSync(join(agentDir, "profiles", "work.json"), "utf8")).toContain(
        '"autoCompact": true',
      );
      expect(notices).toEqual([
        "profile: saved compaction.autoCompact",
        "profile: saved verify.doneGate",
      ]);
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });
});
