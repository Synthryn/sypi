const ROSTER_UNKNOWN_TOOL = /^roster: (.+) — unknown tool "([^"]+)"(?: \(([^)]+)\))?$/u;

/** Collapse one typo repeated across roles without hiding its affected roster. */
export function groupRosterToolWarnings(issues: readonly string[]): readonly string[] {
  const grouped = new Map<string, { tool: string; profile: string | undefined; roles: string[] }>();
  const other: string[] = [];
  for (const issue of issues) {
    const match = ROSTER_UNKNOWN_TOOL.exec(issue);
    if (match === null) {
      other.push(issue);
      continue;
    }
    const file = match[1];
    const tool = match[2];
    const profile = match[3];
    if (file === undefined || tool === undefined) {
      other.push(issue);
      continue;
    }
    const key = `${tool}\u0000${profile ?? ""}`;
    const entry = grouped.get(key) ?? { tool, profile, roles: [] };
    entry.roles.push(file.replace(/\.md$/u, ""));
    grouped.set(key, entry);
  }
  const warnings: string[] = [];
  for (const entry of [...grouped.values()].toSorted((a, b) => a.tool.localeCompare(b.tool))) {
    const roles = [...new Set(entry.roles)].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const profile = entry.profile === undefined ? "" : ` (${entry.profile})`;
    if (roles.length === 1) {
      warnings.push(`roster: ${roles[0]}.md — unknown tool "${entry.tool}"${profile}`);
      continue;
    }
    warnings.push(`roster: unknown tool "${entry.tool}"${profile} — roles: ${roles.join(", ")}`);
  }
  return [...other.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0)), ...warnings];
}
