import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, sep } from "node:path";
import type { ChildRoleBinding } from "../../../protocol/src/child-work-contract.ts";
import { isDeniedPath } from "../tools/denied-paths.ts";
import { isDeepStrictEqual } from "node:util";

const MAX_FILES = 32;
const MAX_BYTES = 16 * 1024;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

/** One agent role file: a role's name, label and instructions, and optionally the tools and model it narrows to. */
interface RoleFile {
  readonly name: string;
  readonly label: string;
  readonly instructions: string;
  /** Tool ids the role keeps; absent keeps all of the base role's. */
  readonly tools?: readonly string[];
  /** A `modelReference` from the user's approved list. */
  readonly model?: string;
  /** Skill folder names (`skills` / `autoloadSkills`) whose SKILL.md is read into the instructions. */
  readonly skills?: readonly string[];
}

/** `---` frontmatter of `key: value` lines, then the instructions; `undefined` when the file is not a role. */
export function parseRoleFile(file: string, source: string): RoleFile | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/u.exec(source);
  if (!match) return undefined;
  const fields = new Map<string, string>();
  for (const line of (match[1] ?? "").split(/\r?\n/u)) {
    const pair = /^([A-Za-z]+):\s*(.*?)\s*$/u.exec(line);
    if (pair?.[1] !== undefined && pair[2] !== undefined) fields.set(pair[1], pair[2]);
  }
  const name = fields.get("name") || basename(file).replace(/\.md$/u, "");
  const instructions = (match[2] ?? "").trim();
  if (!NAME.test(name) || instructions === "") return undefined;
  const tools = fields.get("tools");
  const model = fields.get("model");
  const skills = [...new Set([fields.get("skills"), fields.get("autoloadSkills")].flatMap(list))];
  return {
    name,
    label: fields.get("label") || fields.get("description") || name,
    instructions,
    ...(tools === undefined
      ? {}
      : {
          tools: list(tools),
        }),
    ...(model && model !== "inherit" ? { model } : {}),
    ...(skills.length === 0 ? {} : { skills }),
  };
}

const SKILL_BYTES = 8 * 1024;

/** Comma or `[a, b]` list of a frontmatter value; `undefined` is an empty list. */
const list = (value: string | undefined): string[] =>
  (value ?? "")
    .replace(/^\[|\]$/gu, "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

/**
 * The role with each named skill's SKILL.md (frontmatter dropped) appended to its instructions.
 * Skills live beside the agents folder, as `.claude/agents` sits beside `.claude/skills`; a missing
 * or oversized skill is skipped, as is one that resolves outside the skills folder (a symlink) or
 * sits on a denied path, so a file never reads outside that folder.
 */
function withSkills(role: RoleFile, dir: string): RoleFile {
  const parts = (role.skills ?? []).flatMap((skill) => {
    if (!NAME.test(skill)) return [];
    try {
      const root = realpathSync(join(dir, "..", "skills"));
      const path = realpathSync(join(root, skill, "SKILL.md"));
      if (!path.startsWith(root + sep) || isDeniedPath(path)) return [];
      const info = statSync(path);
      if (!info.isFile() || info.size > SKILL_BYTES) return [];
      const body = readFileSync(path, "utf8").replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?/u, "");
      return [`Skill ${skill}:\n${body.trim()}`];
    } catch {
      return [];
    }
  });
  return parts.length === 0
    ? role
    : { ...role, instructions: [role.instructions, ...parts].join("\n\n") };
}

/** The role files in each folder, in order; the first folder to name a role wins. Unreadable files are skipped. */
export function readRoleFiles(dirs: readonly string[]): readonly RoleFile[] {
  const found = new Map<string, RoleFile>();
  for (const dir of dirs) {
    let names: string[];
    try {
      names = readdirSync(dir)
        .filter((name) => name.endsWith(".md"))
        .toSorted()
        .slice(0, MAX_FILES);
    } catch {
      continue;
    }
    for (const name of names) {
      try {
        const path = join(dir, name);
        if (isDeniedPath(path)) continue;
        if (!statSync(path).isFile() || statSync(path).size > MAX_BYTES) continue;
        const role = parseRoleFile(path, readFileSync(path, "utf8"));
        if (role !== undefined && !found.has(role.name))
          found.set(role.name, withSkills(role, dir));
      } catch {
        // A file that cannot be read is not a role.
      }
    }
  }
  return [...found.values()];
}

/**
 * Role bindings for the files, one per contribution that offers a base role. A file never adds
 * authority: it keeps the base role's credential, grants and a subset of its tools; a model comes
 * only from the user's approved list. A role the profile already defines keeps its own binding.
 */
export function bindRoleFiles(
  files: readonly RoleFile[],
  base: readonly ChildRoleBinding[],
  approved: readonly { readonly credentialReference: string; readonly modelReference: string }[],
): readonly ChildRoleBinding[] {
  const contributions = [
    ...new Set(
      base.map((role) => JSON.stringify([role.origin, role.packageId, role.contributionId])),
    ),
  ];
  return contributions.flatMap((key) => {
    const own = base.filter(
      (role) => JSON.stringify([role.origin, role.packageId, role.contributionId]) === key,
    );
    const root = own.find((role) => role.roleId === "general") ?? own[0];
    if (root === undefined) return [];
    return files.flatMap((file): ChildRoleBinding[] => {
      if (own.some((role) => role.roleId === file.name)) return [];
      const model =
        file.model === undefined
          ? undefined
          : approved.find((entry) => entry.modelReference === file.model);
      // A model off the approved list (a Claude alias such as `sonnet`) is ignored, never added.
      const tools =
        file.tools === undefined
          ? root.tools
          : root.tools.filter(
              (tool) =>
                tool.kind === "core" &&
                file.tools?.some((id) => id.toLowerCase() === tool.id.toLowerCase()),
            );
      const binding = {
        ...root,
        ...model,
        roleId: file.name,
        label: file.label,
        instructions: file.instructions,
        effort: model === undefined ? root.effort : null,
        tools,
      };
      const revision = `file-${createHash("sha256").update(JSON.stringify(binding)).digest("hex").slice(0, 16)}`;
      return [{ ...binding, revision }];
    });
  });
}

/** Whether `role` stays inside what `offered` grants: the same package and contribution, grants and tools a subset. */
export function withinOffered(
  role: ChildRoleBinding,
  offered: readonly ChildRoleBinding[],
): boolean {
  return offered.some(
    (candidate) =>
      isDeepStrictEqual(candidate, role) ||
      (candidate.origin === role.origin &&
        candidate.packageId === role.packageId &&
        candidate.contributionId === role.contributionId &&
        role.fileGrantIds.every((id) => candidate.fileGrantIds.includes(id)) &&
        role.tools.every((tool) => candidate.tools.some((own) => isDeepStrictEqual(own, tool)))),
  );
}
