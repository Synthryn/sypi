import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getModel } from "@synthryn/sypi-ai/compat";
import { afterEach, describe, expect, test } from "vitest";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { buildSystemPrompt } from "../src/core/system-prompt.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function testModel() {
  const model = getModel("anthropic", "claude-sonnet-4-5");
  if (!model) throw new Error("expected anthropic/claude-sonnet-4-5 in the test catalog");
  return model;
}

async function sessionPrompt(
  cwd: string,
  agentDir: string,
  projectTrusted: boolean,
): Promise<string> {
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    model: testModel(),
    sessionManager: SessionManager.inMemory(cwd),
    settingsManager: SettingsManager.create(cwd, agentDir, { projectTrusted }),
  });
  try {
    return session.systemPrompt;
  } finally {
    session.dispose();
  }
}

describe("buildSystemPrompt", () => {
  describe("empty tools", () => {
    test("shows (none) for empty tools list", () => {
      const prompt = buildSystemPrompt({
        selectedTools: [],
        contextFiles: [],
        skills: [],
        cwd: process.cwd(),
      });

      expect(prompt).toContain("Available tools:\n(none)");
    });

    test("shows file paths guideline even with no tools", () => {
      const prompt = buildSystemPrompt({
        selectedTools: [],
        contextFiles: [],
        skills: [],
        cwd: process.cwd(),
      });

      expect(prompt).toContain("Show file paths clearly");
    });
  });

  describe("default tools", () => {
    test("includes all default tools when snippets are provided", () => {
      const prompt = buildSystemPrompt({
        toolSnippets: {
          read: "Read file contents",
          bash: "Execute bash commands",
          edit: "Make surgical edits",
          write: "Create or overwrite files",
        },
        contextFiles: [],
        skills: [],
        cwd: process.cwd(),
      });

      expect(prompt).toContain("- read:");
      expect(prompt).toContain("- bash:");
      expect(prompt).toContain("- edit:");
      expect(prompt).toContain("- write:");
    });

    test("carries no documentation pointers of its own", () => {
      const prompt = buildSystemPrompt({
        contextFiles: [],
        skills: [],
        cwd: process.cwd(),
      });

      // Documentation pointers are assembled and profile-gated outside this
      // package; the base prompt must not reintroduce a copy of them.
      expect(prompt).not.toMatch(/documentation \(read only when/i);
      expect(prompt).not.toContain("docs/environment-variables.md");
    });
  });

  describe("custom tool snippets", () => {
    test("includes custom tools in available tools section when promptSnippet is provided", () => {
      const prompt = buildSystemPrompt({
        selectedTools: ["read", "dynamic_tool"],
        toolSnippets: {
          dynamic_tool: "Run dynamic test behavior",
        },
        contextFiles: [],
        skills: [],
        cwd: process.cwd(),
      });

      expect(prompt).toContain("- dynamic_tool: Run dynamic test behavior");
    });

    test("omits custom tools from available tools section when promptSnippet is not provided", () => {
      const prompt = buildSystemPrompt({
        selectedTools: ["read", "dynamic_tool"],
        contextFiles: [],
        skills: [],
        cwd: process.cwd(),
      });

      expect(prompt).not.toContain("dynamic_tool");
    });
  });

  describe("prompt guidelines", () => {
    test("appends promptGuidelines to default guidelines", () => {
      const prompt = buildSystemPrompt({
        selectedTools: ["read", "dynamic_tool"],
        promptGuidelines: ["Use dynamic_tool for project summaries."],
        contextFiles: [],
        skills: [],
        cwd: process.cwd(),
      });

      expect(prompt).toContain("- Use dynamic_tool for project summaries.");
    });

    test("deduplicates and trims promptGuidelines", () => {
      const prompt = buildSystemPrompt({
        selectedTools: ["read", "dynamic_tool"],
        promptGuidelines: [
          "Use dynamic_tool for summaries.",
          "  Use dynamic_tool for summaries.  ",
          "   ",
        ],
        contextFiles: [],
        skills: [],
        cwd: process.cwd(),
      });

      expect(prompt.match(/- Use dynamic_tool for summaries\./g)).toHaveLength(1);
    });

    test("keeps the built-in defaults when no profile guidelines are supplied", () => {
      const prompt = buildSystemPrompt({
        contextFiles: [],
        skills: [],
        cwd: process.cwd(),
      });

      expect(prompt).toContain("- Be concise in your responses");
      expect(prompt).toContain("- Show file paths clearly when working with files");
      expect(prompt).toContain("- Before finishing, run the project's full test suite");
    });

    test("profile guidelines replace the built-in defaults when present", () => {
      const prompt = buildSystemPrompt({
        selectedTools: ["bash"],
        profilePromptGuidelines: [{ text: "Always quote file paths." }],
        contextFiles: [],
        skills: [],
        cwd: process.cwd(),
      });

      expect(prompt).toContain("- Always quote file paths.");
      expect(prompt).not.toContain("- Be concise in your responses");
      expect(prompt).not.toContain("- Show file paths clearly when working with files");
      expect(prompt).not.toContain("- Use bash for file operations");
    });

    test("excludes disabled profile guidelines from the built prompt", () => {
      const prompt = buildSystemPrompt({
        selectedTools: ["read"],
        profilePromptGuidelines: [
          { text: "Keep replies short.", enabled: false },
          { text: "List file paths verbatim." },
          { text: "  Prefer the suite-only test variant.  " },
        ],
        contextFiles: [],
        skills: [],
        cwd: process.cwd(),
      });

      expect(prompt).not.toContain("- Keep replies short.");
      expect(prompt).toContain("- List file paths verbatim.");
      // Omitted `enabled` defaults to on; whitespace is trimmed like tool bullets.
      expect(prompt).toContain("- Prefer the suite-only test variant.");
      expect(prompt).not.toContain("- Be concise in your responses");
    });

    test("an empty profile guideline list disables every guideline", () => {
      const prompt = buildSystemPrompt({
        selectedTools: ["read"],
        profilePromptGuidelines: [],
        contextFiles: [],
        skills: [],
        cwd: process.cwd(),
      });

      expect(prompt).not.toContain("- Be concise in your responses");
      expect(prompt).not.toContain("- Show file paths clearly when working with files");
    });

    test("AgentSession reads profile guidelines from its configured agent root", async () => {
      const root = mkdtempSync(join(tmpdir(), "sypi-system-prompt-root-"));
      tempDirs.push(root);
      const cwd = join(root, "project");
      const agentDir = join(root, "custom-agent-root");
      mkdirSync(cwd, { recursive: true });
      mkdirSync(join(agentDir, "profiles"), { recursive: true });
      writeFileSync(
        join(agentDir, "profiles", "trusted.json"),
        JSON.stringify({ promptGuidelines: [{ text: "Use the configured state root." }] }),
      );

      const prompt = await sessionPrompt(cwd, agentDir, false);

      expect(prompt).toContain("- Use the configured state root.");
      expect(prompt).not.toContain("- Be concise in your responses");
    });

    test("AgentSession applies trusted project guidelines after global profile guidelines", async () => {
      const root = mkdtempSync(join(tmpdir(), "sypi-system-prompt-trust-"));
      tempDirs.push(root);
      const cwd = join(root, "project");
      const agentDir = join(root, "agent");
      mkdirSync(join(agentDir, "profiles"), { recursive: true });
      mkdirSync(join(cwd, ".sypi"), { recursive: true });
      writeFileSync(
        join(agentDir, "profiles", "trusted.json"),
        JSON.stringify({ promptGuidelines: [{ text: "Use the global guideline." }] }),
      );
      writeFileSync(
        join(cwd, ".sypi", "profile.json"),
        JSON.stringify({ promptGuidelines: [{ text: "Use the trusted project guideline." }] }),
      );

      const untrustedPrompt = await sessionPrompt(cwd, agentDir, false);
      const trustedPrompt = await sessionPrompt(cwd, agentDir, true);

      expect(untrustedPrompt).toContain("- Use the global guideline.");
      expect(untrustedPrompt).not.toContain("- Use the trusted project guideline.");
      expect(trustedPrompt).toContain("- Use the trusted project guideline.");
      expect(trustedPrompt).not.toContain("- Use the global guideline.");
      expect(trustedPrompt).not.toContain("- Be concise in your responses");
    });
  });
});
