/**
 * Skills Configuration
 *
 * Skills provide specialized instructions loaded into the system prompt.
 * Discover, filter, merge, or replace them.
 */

import {
  createAgentSession,
  createSyntheticSourceInfo,
  DefaultResourceLoader,
  getAgentDir,
  SessionManager,
  type Skill,
} from "@synthryn/sypi-coding-agent";

// Or define custom skills inline
const customSkill: Skill = {
  name: "my-skill",
  description: "Custom project instructions",
  filePath: "/virtual/SKILL.md",
  baseDir: "/virtual",
  sourceInfo: createSyntheticSourceInfo("/virtual/SKILL.md", { source: "sdk" }),
  disableModelInvocation: false,
};

const loader = new DefaultResourceLoader({
  cwd: process.cwd(),
  agentDir: getAgentDir(),
  skillsOverride: (current) => {
    const filteredSkills = current.skills.filter(
      (s) => s.name.includes("browser") || s.name.includes("search"),
    );
    return {
      skills: [...filteredSkills, customSkill],
      diagnostics: current.diagnostics,
    };
  },
});
await loader.reload();

// Discover all skills from cwd/.sypi/skills, ~/.sypi/skills, etc.
const { skills: allSkills, diagnostics } = loader.getSkills();
process.stdout.write(`Discovered skills: ${JSON.stringify(allSkills.map((s) => s.name))}\n`);
if (diagnostics.length > 0) {
  process.stdout.write(`Warnings: ${JSON.stringify(diagnostics)}\n`);
}

const { session } = await createAgentSession({
  resourceLoader: loader,
  sessionManager: SessionManager.inMemory(),
});
process.stdout.write("Session created with filtered skills\n");
session.dispose();
