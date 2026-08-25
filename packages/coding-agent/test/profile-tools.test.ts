import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getModel } from "@synthryn/sypi-ai/compat";
import { afterEach, describe, expect, it } from "vitest";
import { writeProfileDocument } from "../src/core/profile.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

const tempDirectories: string[] = [];

afterEach(() => {
  for (const directory of tempDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("profile tool selection", () => {
  it("uses the profile list as the active default while retaining the registry", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-profile-tools-"));
    tempDirectories.push(root);
    const agentDir = join(root, "agent");
    const settingsManager = SettingsManager.create(root, agentDir);
    writeProfileDocument(agentDir, "trusted", { tools: ["read"] });

    const model = getModel("anthropic", "claude-sonnet-4-5");
    if (model === undefined) throw new Error("expected anthropic model");
    const { session } = await createAgentSession({
      cwd: root,
      agentDir,
      model,
      settingsManager,
      sessionManager: SessionManager.inMemory(),
    });

    expect(session.getActiveToolNames()).toEqual(["read"]);
    expect(session.getAllTools().map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["read", "bash", "edit", "write"]),
    );
    session.dispose();
  });
});
