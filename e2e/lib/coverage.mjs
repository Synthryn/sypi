import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "coverage.json");

/** Checks coverage.json against the scenarios. Returns `{ lines, ok }`. */
export function checkCoverage(scenarios) {
  const { features } = JSON.parse(readFileSync(FILE, "utf8"));
  const ids = new Set(scenarios.map((s) => s.id));
  const lines = [];
  const core = features.filter((f) => f.kind === "core");
  const plugin = features.filter((f) => f.kind === "plugin");
  const problems = [];
  const used = new Set();
  const seen = new Set();
  for (const f of features) {
    if (seen.has(f.id)) problems.push(`duplicate feature id ${f.id}`);
    seen.add(f.id);
    if (f.kind === "plugin" && !f.reason) problems.push(`plugin feature ${f.id} has no reason`);
    if (f.kind !== "core" && f.kind !== "plugin")
      problems.push(`feature ${f.id}: kind must be core or plugin`);
    for (const s of f.scenarios ?? []) {
      used.add(s);
      if (!ids.has(s)) problems.push(`feature ${f.id} maps to unknown scenario ${s}`);
    }
  }
  const unmapped = core.filter((f) => !(f.scenarios ?? []).some((s) => ids.has(s)));
  const unreferenced = scenarios.filter((s) => !used.has(s.id));
  lines.push(
    `core features: ${core.length}  covered: ${core.length - unmapped.length}  unmapped: ${unmapped.length}  plugin-provided (excluded): ${plugin.length}`,
  );
  const byArea = new Map();
  for (const f of unmapped) byArea.set(f.area, [...(byArea.get(f.area) ?? []), f]);
  for (const [area, list] of byArea) {
    lines.push(`\nUNMAPPED ${area} (${list.length})`);
    for (const f of list) lines.push(`  ${f.id.padEnd(34)} ${f.title}`);
  }
  for (const s of unreferenced) problems.push(`scenario ${s.id} is not mapped from any feature`);
  for (const p of problems) lines.push(`PROBLEM ${p}`);
  return { lines, ok: unmapped.length === 0 && problems.length === 0 };
}
