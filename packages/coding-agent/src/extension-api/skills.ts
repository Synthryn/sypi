/**
 * Skills surface: enumerate skills with the host loader, render the
 * `<available_skills>` prompt block, and strip skill frontmatter. Extensions
 * reuse the host machinery instead of running a parallel loader, so skill
 * semantics (name fallback, required description, ignore files) stay in one
 * place.
 */

/** Load every standard skill under a directory with the host loader. */
export { loadSkillsFromDir } from "../core/skills.ts";
/** Options for loadSkillsFromDir. */
export type { LoadSkillsFromDirOptions } from "../core/skills.ts";
/** Loaded skills plus validation diagnostics. */
export type { LoadSkillsResult } from "../core/skills.ts";
/** A parsed skill: metadata plus its file locations. */
export type { Skill, SkillFrontmatter } from "../core/skills.ts";
/** Render the host `<available_skills>` prompt block for a skill list. */
export { formatSkillsForPrompt } from "../core/skills.ts";
/** Strip YAML frontmatter from a skill file's text. */
export { stripFrontmatter } from "../utils/frontmatter.ts";
