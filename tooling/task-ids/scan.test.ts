import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Finding, scanTracker } from "./scan.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Builds a throwaway tracker; a `null` body writes a file with no front matter. */
function tracker(files: Record<string, string | null>): string {
  const root = mkdtempSync(join(tmpdir(), "task-ids-"));
  roots.push(root);
  for (const [rel, id] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, id === null ? "- a bare note\n" : `---\nid: ${id}\nstatus: todo\n---\n`);
  }
  return root;
}

function ticket(rel: string): [string, string] {
  const name = rel.slice(rel.lastIndexOf("/") + 1, -".md".length);
  return [rel, name];
}

function tickets(...rels: readonly string[]): Record<string, string> {
  return Object.fromEntries(rels.map(ticket));
}

function kinds(findings: readonly Finding[]): string[] {
  return findings.map((finding) => finding.kind);
}

describe("tracker id scan", () => {
  it("accepts two independently numbered generations sharing ids", () => {
    const root = tracker(tickets("T-001.md", "T-002.md", "archive/T-001.md", "archive/T-002.md"));
    const result = scanTracker(root);
    expect(result.findings).toEqual([]);
    expect(result.liveCount).toBe(2);
    expect(result.archiveCount).toBe(2);
  });

  it("catches a duplicate id inside one namespace across zero padding", () => {
    const root = tracker(tickets("T-009.md", "T-9.md"));
    const result = scanTracker(root);
    expect(result.findings).toEqual([
      { kind: "duplicate-id", namespace: "live", id: 9, files: ["T-009.md", "T-9.md"] },
    ]);
  });

  it("catches front matter that disagrees with the filename", () => {
    const root = tracker({ "T-010.md": "T-011" });
    expect(scanTracker(root).findings).toEqual([
      { kind: "id-mismatch", namespace: "live", file: "T-010.md", declared: "T-011" },
    ]);
  });

  it("catches a ticket-shaped file inside a namespace with no front-matter id", () => {
    const root = tracker({ "T-010.md": null });
    expect(scanTracker(root).findings).toEqual([
      { kind: "id-missing", namespace: "live", file: "T-010.md" },
    ]);
  });

  it("fails when the live maximum has fallen below the archive maximum", () => {
    const root = tracker(tickets("T-005.md", "archive/T-050.md"));
    expect(scanTracker(root).findings).toEqual([
      { kind: "allocation-unsafe", liveMax: 5, archiveMax: 50 },
    ]);
  });

  it("passes once the live maximum leads the archive, however much they overlap", () => {
    const root = tracker(tickets("T-005.md", "T-051.md", "archive/T-005.md", "archive/T-050.md"));
    const result = scanTracker(root);
    expect(result.findings).toEqual([]);
    expect(result.nextSafeId).toBe(52);
  });

  it("reports a file below a namespace root as advice, not a failure", () => {
    const root = tracker({ ...tickets("archive/T-005.md"), "archive/nested/T-005.md": null });
    const result = scanTracker(root);
    expect(result.findings).toEqual([]);
    expect(result.advisories).toEqual([
      { kind: "out-of-namespace", file: join("archive", "nested", "T-005.md") },
    ]);
    expect(result.archiveCount).toBe(1);
  });

  it("keeps a stray high number out of the next allocation", () => {
    const root = tracker({ ...tickets("T-005.md"), "archive/nested/T-900.md": null });
    expect(scanTracker(root).nextSafeId).toBe(901);
  });

  it("ignores files that are not ticket-shaped", () => {
    const root = tracker({ ...tickets("T-005.md"), ".ordna/config.yaml": null, "notes.md": null });
    const result = scanTracker(root);
    expect(result.findings).toEqual([]);
    expect(result.advisories).toEqual([]);
    expect(result.liveCount).toBe(1);
  });

  it("starts numbering at one for an empty tracker", () => {
    const result = scanTracker(tracker({}));
    expect(result.nextSafeId).toBe(1);
    expect(kinds(result.findings)).toEqual([]);
  });
});
