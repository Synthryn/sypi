import { createHash } from "node:crypto";
import { join } from "node:path";
import type { Mode, ModePlan } from "./mode.ts";
import type { Effects } from "./mode-store.ts";

export const DEFAULT_DIR = ".sypi/plans";

/** The most one approved `workspace.write` holds. */
const WRITE_LIMIT = 24 * 1024;

/**
 * The folder plans are saved in: workspace-relative with no way out of it. Empty means the default;
 * anything absolute, with `..`, a backslash or a control character is refused, not repaired.
 */
export function autosaveDir(value: unknown): string {
  if (value === undefined || value === "") return DEFAULT_DIR;
  const dir = typeof value === "string" ? value.trim().replace(/\/+$/u, "") : "";
  if (
    dir === "" ||
    dir.length > 200 ||
    dir.startsWith("/") ||
    // eslint-disable-next-line no-control-regex
    /[\\\u0000-\u001f]/u.test(dir) ||
    dir.split("/").some((part) => part === ".." || part === "." || part === "")
  )
    throw new Error("autosaveDir must be a folder inside the workspace, such as .sypi/plans");
  return dir;
}

/** The plan as a Markdown document: title, where it stands, objective, numbered steps with their files, risks. */
export function planDocument(mode: Mode, plan: ModePlan): string {
  const lines = [
    `# ${plan.title}`,
    "",
    `Status: ${mode.phase === "approved" ? "approved" : "awaiting approval"}`,
  ];
  if (mode.objective) lines.push("", `Objective: ${mode.objective}`);
  lines.push("", "## Steps", "");
  plan.steps.forEach((step, index) => {
    lines.push(`${index + 1}. ${step.text}`);
    if (step.files.length > 0) lines.push(`   Files: ${step.files.join(", ")}`);
  });
  if (plan.risks.length > 0)
    lines.push("", "## Risks", "", ...plan.risks.map((risk) => `- ${risk}`));
  return `${lines.join("\n")}\n`;
}

const slug = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40)
    .replace(/-+$/u, "") || "plan";

/**
 * Saves a session's plan whenever it is submitted or approved, through the package's approved
 * `workspace.write` (the person sees and answers each write). A session keeps one file: the first
 * save names it, later saves replace it against the digest this process wrote.
 */
export class Autosaver {
  private readonly files = new Map<string, { readonly path: string; readonly digest: string }>();
  constructor(
    private readonly effects: Pick<Effects, "autosave" | "run">,
    private readonly workspace: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** The workspace-relative path saved, or `undefined` when autosave is off or the mode holds no plan to save. */
  async save(occurrenceId: string, sessionId: string, mode: Mode): Promise<string | undefined> {
    if (mode.plan === null || (mode.phase !== "review" && mode.phase !== "approved"))
      return undefined;
    const dir = await this.effects.autosave(occurrenceId);
    if (dir === undefined) return undefined;
    const text = planDocument(mode, mode.plan);
    if (Buffer.byteLength(text) > WRITE_LIMIT) throw new Error("the plan is too long to save");
    const held = this.files.get(sessionId);
    const path =
      held?.path ??
      `${dir}/${this.now()
        .toISOString()
        .replace(/[-:]|\.\d+/gu, "")
        .replace("T", "-")
        .slice(0, 15)}-${slug(mode.plan.title)}.md`;
    await this.effects.run(
      occurrenceId,
      {
        kind: "workspace.write",
        path: join(this.workspace, path),
        expectedDigest: held?.digest ?? null,
        newText: text,
      },
      120_000,
    );
    this.files.set(sessionId, { path, digest: createHash("sha256").update(text).digest("hex") });
    return path;
  }
}
