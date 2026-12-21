import type { PluginHostJson } from "@synthryn/sypi/sdk/host";
import {
  build,
  isSkillName,
  isText,
  safeRelative,
  type PackageFile,
  type SkillPackage,
} from "./skill.ts";

const quote = (value: string) => JSON.stringify(value.replaceAll(/\s+/gu, " ").trim());

/** A skill the model drafted: SKILL.md assembled from name, description and body, plus resource files. */
export function draft(input: PluginHostJson): SkillPackage {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid input");
  const { name, description, body, files } = input as Record<string, unknown>;
  if (!isSkillName(name))
    throw new Error("name must be lowercase letters and digits joined by hyphens");
  if (typeof description !== "string" || description.trim() === "")
    throw new Error("description is required");
  if (typeof body !== "string") throw new Error("body is required");
  const resources: PackageFile[] = [];
  for (const item of Array.isArray(files) ? files : []) {
    const { path, content } = (item ?? {}) as Record<string, unknown>;
    if (
      typeof path !== "string" ||
      typeof content !== "string" ||
      !safeRelative(path) ||
      path === "SKILL.md"
    )
      throw new Error("each file needs a safe relative path (not SKILL.md) and text content");
    if (resources.some((file) => file.path === path)) throw new Error(`${path} is listed twice`);
    const bytes = Buffer.from(content, "utf8");
    if (!isText(bytes)) throw new Error(`${path} must be text`);
    resources.push({ path, bytes });
  }
  const skill = Buffer.from(
    `---\nname: ${name}\ndescription: ${quote(description)}\n---\n\n${body.trim()}\n`,
    "utf8",
  );
  const built = build([{ path: "SKILL.md", bytes: skill }, ...resources]);
  if (!built.ok) throw new Error(built.reason);
  return built.pkg;
}
