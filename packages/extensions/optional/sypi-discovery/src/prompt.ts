/**
 * Markdown command reading for discovered slash commands: read the file and
 * strip YAML frontmatter so only the prompt body reaches the model, mirroring
 * how the builtin prompt-template loader treats the same files.
 */
import { readFileSync } from "node:fs";

/** Read a discovered command file; null when unreadable (deleted since scan). */
export function readCommandMarkdown(path: string): string | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  return stripFrontmatter(text);
}

/** Drop a leading `---\n...\n---\n` frontmatter block when present. */
export function stripFrontmatter(content: string): string {
  if (!content.startsWith("---")) return content;
  const end = content.indexOf("\n---", 3);
  if (end === -1) return content;
  return content.slice(end + 4).replace(/^\n/, "");
}
