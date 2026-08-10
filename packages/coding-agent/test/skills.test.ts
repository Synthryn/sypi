import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ResourceDiagnostic } from "../src/core/diagnostics.ts";
import {
  formatSkillsForPrompt,
  loadSkills,
  loadSkillsFromDir,
  type Skill,
} from "../src/core/skills.ts";
import { clearExternalResources, setExternalSkillRoots } from "../src/core/discovery/external.ts";
import { createSyntheticSourceInfo } from "../src/core/source-info.ts";

const fixturesDir = resolve(__dirname, "fixtures/skills");
const collisionFixturesDir = resolve(__dirname, "fixtures/skills-collision");

function writeTestSkill(dir: string, name: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "SKILL.md"),
    `---\nname: ${name}\ndescription: The ${name} skill.\n---\n`,
  );
}

function createTestSkill(options: {
  name: string;
  description: string;
  filePath: string;
  baseDir: string;
  disableModelInvocation?: boolean;
  source?: string;
}): Skill {
  return {
    name: options.name,
    description: options.description,
    filePath: options.filePath,
    baseDir: options.baseDir,
    sourceInfo: createSyntheticSourceInfo(options.filePath, { source: options.source ?? "test" }),
    disableModelInvocation: options.disableModelInvocation ?? false,
  };
}

describe("skills", () => {
  describe("loadSkillsFromDir", () => {
    it("should load a valid skill", () => {
      const { skills, diagnostics } = loadSkillsFromDir({
        dir: join(fixturesDir, "valid-skill"),
        source: "test",
      });

      expect(skills).toHaveLength(1);
      expect(skills[0].name).toBe("valid-skill");
      expect(skills[0].description).toBe("A valid skill for testing purposes.");
      expect(skills[0].sourceInfo.source).toBe("test");
      expect(diagnostics).toHaveLength(0);
    });

    it("should allow names that don't match parent directory", () => {
      const { skills, diagnostics } = loadSkillsFromDir({
        dir: join(fixturesDir, "name-mismatch"),
        source: "test",
      });

      expect(skills).toHaveLength(1);
      expect(skills[0].name).toBe("different-name");
      expect(
        diagnostics.some((d: ResourceDiagnostic) =>
          d.message.includes("does not match parent directory"),
        ),
      ).toBe(false);
    });

    it("should warn when name contains invalid characters", () => {
      const { skills, diagnostics } = loadSkillsFromDir({
        dir: join(fixturesDir, "invalid-name-chars"),
        source: "test",
      });

      expect(skills).toHaveLength(1);
      expect(
        diagnostics.some((d: ResourceDiagnostic) => d.message.includes("invalid characters")),
      ).toBe(true);
    });

    it("should warn when name exceeds 64 characters", () => {
      const { skills, diagnostics } = loadSkillsFromDir({
        dir: join(fixturesDir, "long-name"),
        source: "test",
      });

      expect(skills).toHaveLength(1);
      expect(
        diagnostics.some((d: ResourceDiagnostic) => d.message.includes("exceeds 64 characters")),
      ).toBe(true);
    });

    it("should warn and skip skill when description is missing", () => {
      const { skills, diagnostics } = loadSkillsFromDir({
        dir: join(fixturesDir, "missing-description"),
        source: "test",
      });

      expect(skills).toHaveLength(0);
      expect(
        diagnostics.some((d: ResourceDiagnostic) => d.message.includes("description is required")),
      ).toBe(true);
    });

    it("should ignore unknown frontmatter fields", () => {
      const { skills, diagnostics } = loadSkillsFromDir({
        dir: join(fixturesDir, "unknown-field"),
        source: "test",
      });

      expect(skills).toHaveLength(1);
      expect(diagnostics).toHaveLength(0);
    });

    it("should load nested skills recursively", () => {
      const { skills, diagnostics } = loadSkillsFromDir({
        dir: join(fixturesDir, "nested"),
        source: "test",
      });

      expect(skills).toHaveLength(1);
      expect(skills[0].name).toBe("child-skill");
      expect(diagnostics).toHaveLength(0);
    });

    it("should prefer a directory's root SKILL.md over nested SKILL.md files", () => {
      const { skills, diagnostics } = loadSkillsFromDir({
        dir: join(fixturesDir, "root-skill-preferred"),
        source: "test",
      });

      expect(skills).toHaveLength(1);
      expect(skills[0].name).toBe("root-skill-preferred");
      expect(skills[0].description).toBe("Root skill should win.");
      expect(diagnostics).toHaveLength(0);
    });

    it("should skip files without frontmatter", () => {
      const { skills, diagnostics } = loadSkillsFromDir({
        dir: join(fixturesDir, "no-frontmatter"),
        source: "test",
      });

      // no-frontmatter has no description, so it should be skipped
      expect(skills).toHaveLength(0);
      expect(
        diagnostics.some((d: ResourceDiagnostic) => d.message.includes("description is required")),
      ).toBe(true);
    });

    it("should warn and skip skill when YAML frontmatter is invalid", () => {
      const { skills, diagnostics } = loadSkillsFromDir({
        dir: join(fixturesDir, "invalid-yaml"),
        source: "test",
      });

      expect(skills).toHaveLength(0);
      expect(diagnostics.some((d: ResourceDiagnostic) => d.message.includes("at line"))).toBe(true);
    });

    it("should preserve multiline descriptions from YAML", () => {
      const { skills, diagnostics } = loadSkillsFromDir({
        dir: join(fixturesDir, "multiline-description"),
        source: "test",
      });

      expect(skills).toHaveLength(1);
      expect(skills[0].description).toContain("\n");
      expect(skills[0].description).toContain("This is a multiline description.");
      expect(diagnostics).toHaveLength(0);
    });

    it("should warn when name contains consecutive hyphens", () => {
      const { skills, diagnostics } = loadSkillsFromDir({
        dir: join(fixturesDir, "consecutive-hyphens"),
        source: "test",
      });

      expect(skills).toHaveLength(1);
      expect(
        diagnostics.some((d: ResourceDiagnostic) => d.message.includes("consecutive hyphens")),
      ).toBe(true);
    });

    it("should load all skills from fixture directory", () => {
      const { skills } = loadSkillsFromDir({
        dir: fixturesDir,
        source: "test",
      });

      // Should load all skills that have descriptions (even with warnings)
      // valid-skill, name-mismatch, invalid-name-chars, long-name, unknown-field, nested/child-skill, consecutive-hyphens
      // NOT: missing-description, no-frontmatter (both missing descriptions)
      expect(skills.length).toBeGreaterThanOrEqual(6);
    });

    it("should return empty for non-existent directory", () => {
      const { skills, diagnostics } = loadSkillsFromDir({
        dir: "/non/existent/path",
        source: "test",
      });

      expect(skills).toHaveLength(0);
      expect(diagnostics).toHaveLength(0);
    });

    // Root ignores permission bits, so chmod 0o000 never makes a directory
    // unreadable there and this test would pass without exercising anything.
    it.skipIf(process.getuid?.() === 0)(
      "should report an unreadable skill directory as a diagnostic instead of dropping it",
      () => {
        const root = mkdtempSync(join(tmpdir(), "sypi-skill-unreadable-"));
        const readable = join(root, "readable");
        const locked = join(root, "locked");
        writeTestSkill(readable, "readable-skill");
        mkdirSync(locked, { recursive: true });
        chmodSync(locked, 0o000);

        try {
          const { skills, diagnostics } = loadSkillsFromDir({ dir: root, source: "test" });

          // The readable sibling still loads; the locked directory is reported, not swallowed.
          expect(skills.map((skill) => skill.name)).toEqual(["readable-skill"]);
          expect(
            diagnostics.some(
              (d: ResourceDiagnostic) => d.path === locked && d.type === "warning" && d.message,
            ),
          ).toBe(true);
        } finally {
          chmodSync(locked, 0o755);
          rmSync(root, { recursive: true, force: true });
        }
      },
    );

    it("should use parent directory name when name not in frontmatter", () => {
      // The no-frontmatter fixture has no name in frontmatter, so it should use "no-frontmatter"
      // But it also has no description, so it won't load
      // Let's test with a valid skill that relies on directory name
      const { skills } = loadSkillsFromDir({
        dir: join(fixturesDir, "valid-skill"),
        source: "test",
      });

      expect(skills).toHaveLength(1);
      expect(skills[0].name).toBe("valid-skill");
    });

    it("should parse disable-model-invocation frontmatter field", () => {
      const { skills, diagnostics } = loadSkillsFromDir({
        dir: join(fixturesDir, "disable-model-invocation"),
        source: "test",
      });

      expect(skills).toHaveLength(1);
      expect(skills[0].name).toBe("disable-model-invocation");
      expect(skills[0].disableModelInvocation).toBe(true);
      // Should not warn about unknown field
      expect(
        diagnostics.some((d: ResourceDiagnostic) =>
          d.message.includes("unknown frontmatter field"),
        ),
      ).toBe(false);
    });

    it("should default disableModelInvocation to false when not specified", () => {
      const { skills } = loadSkillsFromDir({
        dir: join(fixturesDir, "valid-skill"),
        source: "test",
      });

      expect(skills).toHaveLength(1);
      expect(skills[0].disableModelInvocation).toBe(false);
    });
  });

  describe("symlinked skill directories", () => {
    let linksDir: string;

    beforeAll(() => {
      linksDir = mkdtempSync(join(tmpdir(), "sypi-skill-links-"));
    });

    afterAll(() => {
      rmSync(linksDir, { recursive: true, force: true });
    });

    it("terminates on a symlink cycle and loads each reachable skill once", () => {
      const root = join(linksDir, "cycle");
      writeTestSkill(join(root, "alpha"), "alpha");
      // A link back to an ancestor: without visited-realpath tracking the scan
      // recurses through it forever.
      symlinkSync(root, join(root, "loop"), "dir");

      const { skills } = loadSkillsFromDir({ dir: root, source: "test" });

      expect(skills.map((skill) => skill.name)).toEqual(["alpha"]);
    });

    it("loads a skill through a symlinked dir and scans a dir reached twice only once", () => {
      const root = join(linksDir, "alias");
      mkdirSync(root, { recursive: true });
      const target = join(linksDir, "alias-target");
      writeTestSkill(join(target, "shared"), "shared");
      symlinkSync(target, join(root, "first-link"), "dir");
      symlinkSync(target, join(root, "second-link"), "dir");

      const { skills } = loadSkillsFromDir({ dir: root, source: "test" });

      expect(skills.map((skill) => skill.name)).toEqual(["shared"]);
    });
  });

  describe("formatSkillsForPrompt", () => {
    it("should return empty string for no skills", () => {
      const result = formatSkillsForPrompt([]);
      expect(result).toBe("");
    });

    it("should format skills as XML", () => {
      const skills: Skill[] = [
        createTestSkill({
          name: "test-skill",
          description: "A test skill.",
          filePath: "/path/to/skill/SKILL.md",
          baseDir: "/path/to/skill",
        }),
      ];

      const result = formatSkillsForPrompt(skills);

      expect(result).toContain("<available_skills>");
      expect(result).toContain("</available_skills>");
      expect(result).toContain("<skill>");
      expect(result).toContain("<name>test-skill</name>");
      expect(result).toContain("<description>A test skill.</description>");
      expect(result).toContain("<location>/path/to/skill/SKILL.md</location>");
    });

    it("should include intro text before XML", () => {
      const skills: Skill[] = [
        createTestSkill({
          name: "test-skill",
          description: "A test skill.",
          filePath: "/path/to/skill/SKILL.md",
          baseDir: "/path/to/skill",
        }),
      ];

      const result = formatSkillsForPrompt(skills);
      const xmlStart = result.indexOf("<available_skills>");
      const introText = result.substring(0, xmlStart);

      expect(introText).toContain("The following skills provide specialized instructions");
      expect(introText).toContain("Use the read tool to load a skill's file");
    });

    it("should escape XML special characters", () => {
      const skills: Skill[] = [
        createTestSkill({
          name: "test-skill",
          description: 'A skill with <special> & "characters".',
          filePath: "/path/to/skill/SKILL.md",
          baseDir: "/path/to/skill",
        }),
      ];

      const result = formatSkillsForPrompt(skills);

      expect(result).toContain("&lt;special&gt;");
      expect(result).toContain("&amp;");
      expect(result).toContain("&quot;characters&quot;");
    });

    it("should format multiple skills", () => {
      const skills: Skill[] = [
        createTestSkill({
          name: "skill-one",
          description: "First skill.",
          filePath: "/path/one/SKILL.md",
          baseDir: "/path/one",
        }),
        createTestSkill({
          name: "skill-two",
          description: "Second skill.",
          filePath: "/path/two/SKILL.md",
          baseDir: "/path/two",
        }),
      ];

      const result = formatSkillsForPrompt(skills);

      expect(result).toContain("<name>skill-one</name>");
      expect(result).toContain("<name>skill-two</name>");
      expect((result.match(/<skill>/g) || []).length).toBe(2);
    });

    it("should exclude skills with disableModelInvocation from prompt", () => {
      const skills: Skill[] = [
        createTestSkill({
          name: "visible-skill",
          description: "A visible skill.",
          filePath: "/path/visible/SKILL.md",
          baseDir: "/path/visible",
        }),
        createTestSkill({
          name: "hidden-skill",
          description: "A hidden skill.",
          filePath: "/path/hidden/SKILL.md",
          baseDir: "/path/hidden",
          disableModelInvocation: true,
        }),
      ];

      const result = formatSkillsForPrompt(skills);

      expect(result).toContain("<name>visible-skill</name>");
      expect(result).not.toContain("<name>hidden-skill</name>");
      expect((result.match(/<skill>/g) || []).length).toBe(1);
    });

    it("should return empty string when all skills have disableModelInvocation", () => {
      const skills: Skill[] = [
        createTestSkill({
          name: "hidden-skill",
          description: "A hidden skill.",
          filePath: "/path/hidden/SKILL.md",
          baseDir: "/path/hidden",
          disableModelInvocation: true,
        }),
      ];

      const result = formatSkillsForPrompt(skills);
      expect(result).toBe("");
    });
  });

  describe("loadSkills with options", () => {
    const emptyAgentDir = resolve(__dirname, "fixtures/empty-agent");
    const emptyCwd = resolve(__dirname, "fixtures/empty-cwd");
    let skillsHomeDir: string;
    let homeSkillsDir: string;

    beforeAll(() => {
      skillsHomeDir = mkdtempSync(join(tmpdir(), "sypi-skills-"));
      homeSkillsDir = join(skillsHomeDir, ".sypi/agent/skills");
      mkdirSync(homeSkillsDir, { recursive: true });
      cpSync(join(fixturesDir, "valid-skill", "SKILL.md"), join(homeSkillsDir, "SKILL.md"));
    });

    afterAll(() => {
      rmSync(skillsHomeDir, { recursive: true, force: true });
    });

    it("should load from explicit skillPaths", () => {
      const { skills, diagnostics } = loadSkills({
        agentDir: emptyAgentDir,
        cwd: emptyCwd,
        skillPaths: [join(fixturesDir, "valid-skill")],
        includeDefaults: true,
      });
      expect(skills).toHaveLength(1);
      expect(skills[0].sourceInfo.scope).toBe("temporary");
      expect(diagnostics).toHaveLength(0);
    });

    it("should warn when skill path does not exist", () => {
      const { skills, diagnostics } = loadSkills({
        agentDir: emptyAgentDir,
        cwd: emptyCwd,
        skillPaths: ["/non/existent/path"],
        includeDefaults: true,
      });
      expect(skills).toHaveLength(0);
      expect(
        diagnostics.some((d: ResourceDiagnostic) => d.message.includes("does not exist")),
      ).toBe(true);
    });

    it("should expand ~ in skillPaths", () => {
      const originalHome = process.env.HOME;
      process.env.HOME = skillsHomeDir;
      try {
        const { skills: withTilde } = loadSkills({
          agentDir: emptyAgentDir,
          cwd: emptyCwd,
          skillPaths: ["~/.sypi/agent/skills"],
          includeDefaults: true,
        });
        const { skills: withoutTilde } = loadSkills({
          agentDir: emptyAgentDir,
          cwd: emptyCwd,
          skillPaths: [homeSkillsDir],
          includeDefaults: true,
        });
        expect(withTilde.length).toBe(withoutTilde.length);
        expect(withTilde.length).toBeGreaterThan(0);
      } finally {
        if (originalHome === undefined) delete process.env.HOME;
        else process.env.HOME = originalHome;
      }
    });
  });

  describe("loadSkills with external roots", () => {
    const emptyAgentDir = resolve(__dirname, "fixtures/empty-agent");
    const emptyCwd = resolve(__dirname, "fixtures/empty-cwd");
    let externalDir: string;
    let sypiSkillDir: string;

    beforeEach(() => {
      clearExternalResources();
      externalDir = mkdtempSync(join(tmpdir(), "sypi-skill-external-"));
      sypiSkillDir = mkdtempSync(join(tmpdir(), "sypi-skill-sypi-"));
      writeTestSkill(externalDir, "external-skill");
      writeTestSkill(sypiSkillDir, "sypi-skill");
    });

    afterEach(() => {
      clearExternalResources();
      rmSync(externalDir, { recursive: true, force: true });
      rmSync(sypiSkillDir, { recursive: true, force: true });
    });

    it("loads skills from external roots alongside the SyPi roots", () => {
      setExternalSkillRoots([externalDir]);
      const { skills, diagnostics } = loadSkills({
        agentDir: emptyAgentDir,
        cwd: emptyCwd,
        skillPaths: [sypiSkillDir],
        includeDefaults: true,
      });
      expect(skills.map((skill) => skill.name).toSorted()).toEqual([
        "external-skill",
        "sypi-skill",
      ]);
      expect(diagnostics).toHaveLength(0);
    });

    it("keeps the SyPi skill on a name collision: external roots append after SyPi roots", () => {
      writeTestSkill(externalDir, "shared");
      writeTestSkill(sypiSkillDir, "shared");
      setExternalSkillRoots([externalDir]);
      const { skills, diagnostics } = loadSkills({
        agentDir: emptyAgentDir,
        cwd: emptyCwd,
        skillPaths: [sypiSkillDir],
        includeDefaults: true,
      });
      expect(skills).toHaveLength(1);
      expect(skills[0]?.filePath).toBe(join(sypiSkillDir, "SKILL.md"));
      expect(
        diagnostics.some(
          (d: ResourceDiagnostic) =>
            d.type === "collision" && d.collision?.winnerPath === join(sypiSkillDir, "SKILL.md"),
        ),
      ).toBe(true);
    });

    it("warns when an external root does not exist", () => {
      setExternalSkillRoots(["/non/existent/external-root"]);
      const { skills, diagnostics } = loadSkills({
        agentDir: emptyAgentDir,
        cwd: emptyCwd,
        skillPaths: [],
        includeDefaults: true,
      });
      expect(skills).toHaveLength(0);
      expect(
        diagnostics.some((d: ResourceDiagnostic) => d.message.includes("does not exist")),
      ).toBe(true);
    });

    it("leaves loadSkills unchanged when the external registry is empty", () => {
      const { skills, diagnostics } = loadSkills({
        agentDir: emptyAgentDir,
        cwd: emptyCwd,
        skillPaths: [],
        includeDefaults: true,
      });
      expect(skills).toHaveLength(0);
      expect(diagnostics).toHaveLength(0);
    });
  });

  describe("collision handling", () => {
    it("should detect name collisions and keep first skill", () => {
      // Load from first directory
      const first = loadSkillsFromDir({
        dir: join(collisionFixturesDir, "first"),
        source: "first",
      });

      const second = loadSkillsFromDir({
        dir: join(collisionFixturesDir, "second"),
        source: "second",
      });

      // Simulate the collision behavior from loadSkills()
      const skillMap = new Map<string, Skill>();
      const collisionWarnings: Array<{ skillPath: string; message: string }> = [];

      for (const skill of first.skills) {
        skillMap.set(skill.name, skill);
      }

      for (const skill of second.skills) {
        const existing = skillMap.get(skill.name);
        if (existing) {
          collisionWarnings.push({
            skillPath: skill.filePath,
            message: `name collision: "${skill.name}" already loaded from ${existing.filePath}`,
          });
        } else {
          skillMap.set(skill.name, skill);
        }
      }

      expect(skillMap.size).toBe(1);
      expect(skillMap.get("calendar")?.sourceInfo.source).toBe("first");
      expect(collisionWarnings).toHaveLength(1);
      expect(collisionWarnings[0].message).toContain("name collision");
    });
  });
});
