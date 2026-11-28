import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Configuration } from "./config.ts";
import { readText } from "./fsx.ts";
import type { Judged } from "./policy.ts";
import { label } from "./report.ts";
import { copyrightLines } from "./spdx.ts";

export const FORMATS = ["notices", "csv", "json"] as const;
export type Format = (typeof FORMATS)[number];

/** Left in a file between two approved writes; the next write replaces it. */
export const MORE = "<<licenses:more>>";
/** The host takes at most this many bytes of text in one write. */
const HOST_LIMIT = 24 * 1024;

const bytes = (text: string) => Buffer.byteLength(text);
const clipBytes = (text: string, limit: number) =>
  bytes(text) <= limit
    ? text
    : `${Buffer.from(text)
        .subarray(0, limit - 4)
        .toString("utf8")}…\n`;

export interface Packed {
  readonly parts: string[];
  /** Blocks that did not fit in `maxParts` writes. */
  readonly omitted: number;
}

/**
 * Cuts `head`, the blocks and `foot` into writes of at most `size` bytes. Every part but the last ends
 * with MORE; blocks left over once `maxParts` writes are full are counted in `omitted` and named by `foot`.
 */
export function pack(
  head: string,
  blocks: readonly string[],
  foot: (omitted: number) => string,
  size: number,
  maxParts: number,
): Packed {
  const room = Math.min(size, HOST_LIMIT) - bytes(MORE) - 400;
  const parts: string[] = [];
  let current = head;
  let omitted = 0;
  for (const [at, raw] of blocks.entries()) {
    const block = clipBytes(raw, room);
    if (bytes(current) + bytes(block) > room) {
      if (parts.length + 1 >= maxParts) {
        omitted = blocks.length - at;
        break;
      }
      parts.push(current);
      current = "";
    }
    current += block;
  }
  parts.push(current + foot(omitted));
  return { parts, omitted };
}

const csvCell = (value: string): string => {
  // A cell that starts like a formula is quoted as text; `@scope/name` is a package name, not a formula.
  const guarded =
    /^[=+\-@\t\r]/u.test(value) && !/^@[\w.-]+\/[\w.-]+$/u.test(value) ? `'${value}` : value;
  return /[",\n\r]/u.test(guarded) ? `"${guarded.replaceAll('"', '""')}"` : guarded;
};

/** One row per package. */
export function csv(list: readonly Judged[], config: Configuration): Packed {
  const head = "name,version,ecosystem,license,declared,status,direct,why\n";
  const rows = list.map(
    (pkg) =>
      `${[pkg.name, pkg.version, pkg.ecosystem, label(pkg.license), pkg.raw, pkg.status, String(pkg.direct), pkg.why].map(csvCell).join(",")}\n`,
  );
  return pack(
    head,
    rows,
    (omitted) => (omitted > 0 ? `# ${omitted} more rows not written (raise exportParts)\n` : ""),
    config.exportPartBytes,
    config.exportParts,
  );
}

/** A package URL (pkg:type/name@version) so tools that read SBOMs can match the package. */
export function purl(pkg: Judged): string {
  const type = { npm: "npm", python: "pypi", cargo: "cargo", go: "golang" }[pkg.ecosystem];
  const name = pkg.ecosystem === "python" ? pkg.name.toLowerCase().replaceAll("_", "-") : pkg.name;
  const path = name
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
  return `pkg:${type}/${path}@${encodeURIComponent(pkg.version)}`;
}

/** An SBOM-like inventory; components are one per line with the comma first, so parts split at any line. */
export function json(list: readonly Judged[], config: Configuration, at: Date): Packed {
  const head = `${JSON.stringify({ format: "licenses-inventory", version: 1, generated: at.toISOString().slice(0, 19) + "Z" }).slice(0, -1)},"components":[\n`;
  const rows = list.map(
    (pkg, index) =>
      `${index === 0 ? " " : ","}${JSON.stringify({
        name: pkg.name,
        version: pkg.version,
        ecosystem: pkg.ecosystem,
        purl: purl(pkg),
        license: pkg.license,
        declared: pkg.raw,
        status: pkg.status,
        direct: pkg.direct,
      })}\n`,
  );
  return pack(
    head,
    rows,
    (omitted) => `],"omitted":${omitted}}\n`,
    config.exportPartBytes,
    config.exportParts,
  );
}

/** THIRD_PARTY_NOTICES: packages grouped by license with their copyright lines, and each distinct license text once. */
export async function notices(list: readonly Judged[], config: Configuration): Promise<Packed> {
  const groups = new Map<string, Judged[]>();
  for (const pkg of list)
    groups.set(label(pkg.license), [...(groups.get(label(pkg.license)) ?? []), pkg]);
  const blocks: string[] = [];
  const shownTexts = new Set<string>();
  for (const [license, members] of [...groups.entries()].toSorted(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const lines: string[] = [];
    let text = "";
    for (const pkg of members) {
      const body = pkg.file === "" ? "" : await readText(pkg.file, 32768);
      const holders = copyrightLines(body);
      lines.push(
        `- ${pkg.name} ${pkg.version}${holders.length > 0 ? ` — ${holders.join("; ")}` : ""}`,
      );
      if (config.noticesTexts && text === "" && body !== "") text = body;
    }
    const fingerprint = createHash("sha256")
      .update(text.replaceAll(/\s+/gu, " ").trim())
      .digest("hex");
    // The same text under another license name is not repeated.
    const repeated = shownTexts.has(fingerprint);
    shownTexts.add(fingerprint);
    const shownText =
      text === "" || repeated
        ? ""
        : `\n\`\`\`text\n${clipBytes(text.trim(), config.noticeTextBytes)}\n\`\`\`\n`;
    blocks.push(`\n## ${license}\n\n${lines.join("\n")}\n${shownText}`);
  }
  return pack(
    `# Third-party notices\n\nThis project uses ${list.length} third-party packages, grouped by license.\n`,
    blocks,
    (omitted) =>
      omitted > 0 ? `\n${omitted} more license groups are not listed (raise exportParts).\n` : "",
    config.exportPartBytes,
    config.exportParts,
  );
}

export interface Writer {
  (spec: Record<string, unknown>): Promise<unknown>;
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * Writes the parts to `path` through the host, which asks the person to approve each as a diff. The first
 * replaces the file (or creates it); each later one replaces the MORE the previous one left. Stops at the
 * first refusal and says what was written.
 */
export async function writeParts(
  path: string,
  parts: readonly string[],
  write: Writer,
): Promise<{ written: number; note: string }> {
  let current: string | null = await readFile(path, "utf8").catch(() => null);
  let written = 0;
  for (const [at, part] of parts.entries()) {
    const text = at < parts.length - 1 ? `${part}${MORE}` : part;
    try {
      await write({
        kind: "workspace.write",
        path,
        expectedDigest: current === null ? null : digest(current),
        ...(at === 0 ? {} : { oldText: MORE }),
        newText: text,
      });
    } catch (error) {
      const why = (error instanceof Error ? error.message : String(error)).slice(0, 200);
      return {
        written,
        note:
          written === 0
            ? `Nothing was written (${why}).`
            : `Stopped after ${written} of ${parts.length} writes (${why}); the file ends with ${MORE}.`,
      };
    }
    current = at === 0 ? text : (current ?? "").replace(MORE, () => text);
    written++;
  }
  return { written, note: "" };
}
