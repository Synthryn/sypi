import { describe, expect, test } from "vitest";
import { buildSystemPrompt } from "../src/core/system-prompt.ts";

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
  });
});
