import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { oneLine } from "@synthryn/sypi/sdk/host";
import type { Configuration, Tone } from "./config.ts";

/** The issue a session is about; the title and status are as last read. */
export interface Link {
  readonly identifier: string;
  readonly title: string;
  readonly state: string;
  readonly stateType: string;
  readonly url: string;
  readonly linkedAt: number;
}
const isLink = (value: unknown): value is Link => {
  const field = (key: string): unknown =>
    typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
  return (
    typeof field("identifier") === "string" &&
    typeof field("title") === "string" &&
    typeof field("state") === "string" &&
    typeof field("stateType") === "string" &&
    typeof field("url") === "string" &&
    typeof field("linkedAt") === "number"
  );
};
const KEPT = 200;

/** Session → linked issue, in one small file of the package's own data folder. */
export class Links {
  private readonly file: string;
  constructor(private readonly directory: string) {
    this.file = join(directory, "links.json");
  }
  private read(): Record<string, Link> {
    let text: string;
    try {
      text = readFileSync(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      // Not JSON: handled with every other unusable content below.
    }
    if (value && typeof value === "object" && !Array.isArray(value))
      return Object.fromEntries(Object.entries(value).filter(([, entry]) => isLink(entry)));
    // Kept for recovery: the next save would otherwise write over it.
    renameSync(this.file, `${this.file}.corrupt-${Date.now()}`);
    return {};
  }
  get(sessionId: string): Link | undefined {
    return this.read()[sessionId];
  }
  set(sessionId: string, link: Link | undefined): void {
    const others = Object.entries(this.read()).filter(([id]) => id !== sessionId);
    const newest = [...others, ...(link ? [[sessionId, link] as const] : [])]
      .toSorted((a, b) => b[1].linkedAt - a[1].linkedAt)
      .slice(0, KEPT);
    mkdirSync(this.directory, { recursive: true });
    // Same folder, then rename: a crash never leaves half a file.
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(Object.fromEntries(newest)));
    renameSync(temporary, this.file);
  }
}

const clean = (value: string, max: number) => oneLine(value).slice(0, max);

export function format(template: string, link: Link): string {
  return clean(
    template
      .replaceAll("{identifier}", link.identifier)
      .replaceAll("{state}", link.state || "?")
      .replaceAll("{title}", link.title),
    120,
  );
}

export const toneOf = (config: Pick<Configuration, "tones" | "stateTones">, type: string): Tone =>
  config.tones ? (config.stateTones[type] ?? "neutral") : "neutral";

export const promptLine = (link: Link): string =>
  clean(
    `The user linked this session to Jira issue ${link.identifier} “${link.title}” (state: ${link.state || "unknown"}). Use the jira tools to read or update it when asked.`,
    400,
  );

/** As Jira's own "create branch" names it: `eng-12-fix-the-header`. */
export const branchName = (link: Pick<Link, "identifier" | "title">): string => {
  const slug = link.title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 40)
    .replaceAll(/-+$/gu, "");
  return slug ? `${link.identifier.toLowerCase()}-${slug}` : link.identifier.toLowerCase();
};
