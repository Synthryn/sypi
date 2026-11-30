export const LEVELS = ["critical", "high", "moderate", "low", "unknown"] as const;
export type Level = (typeof LEVELS)[number];
/** Lower is worse. */
export const levelRank = (level: Level): number => LEVELS.indexOf(level);

const WEIGHTS = {
  AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 },
  AC: { L: 0.77, H: 0.44 },
  UI: { N: 0.85, R: 0.62 },
  CIA: { H: 0.56, L: 0.22, N: 0 },
} as const;

/** FIRST's round-up: the smallest one-decimal number that is not below the value. */
const roundUp = (value: number): number => {
  const whole = Math.round(value * 100_000);
  return whole % 10_000 === 0 ? whole / 100_000 : (Math.floor(whole / 10_000) + 1) / 10;
};

/** The base score of a CVSS 3.0 or 3.1 vector, or undefined for any other text (v2 and v4 vectors are not computed). */
export function cvss3(vector: string): number | undefined {
  if (!/^CVSS:3\.[01]\//u.test(vector)) return undefined;
  const metric = Object.fromEntries(
    vector
      .split("/")
      .slice(1)
      .map((part) => part.split(":")),
  );
  const changed = metric["S"] === "C";
  const av = WEIGHTS.AV[metric["AV"] as keyof typeof WEIGHTS.AV];
  const ac = WEIGHTS.AC[metric["AC"] as keyof typeof WEIGHTS.AC];
  const ui = WEIGHTS.UI[metric["UI"] as keyof typeof WEIGHTS.UI];
  const pr = (
    { N: 0.85, L: changed ? 0.68 : 0.62, H: changed ? 0.5 : 0.27 } as Record<string, number>
  )[metric["PR"] ?? ""];
  const [c, i, a] = ["C", "I", "A"].map(
    (key) => WEIGHTS.CIA[metric[key] as keyof typeof WEIGHTS.CIA],
  );
  if (
    [av, ac, ui, pr, c, i, a].some((weight) => weight === undefined) ||
    !["U", "C"].includes(metric["S"] ?? "")
  )
    return undefined;
  const impactBase = 1 - (1 - (c as number)) * (1 - (i as number)) * (1 - (a as number));
  const impact = changed
    ? 7.52 * (impactBase - 0.029) - 3.25 * (impactBase - 0.02) ** 15
    : 6.42 * impactBase;
  if (impact <= 0) return 0;
  const exploit = 8.22 * (av as number) * (ac as number) * (pr as number) * (ui as number);
  return roundUp(Math.min(changed ? 1.08 * (impact + exploit) : impact + exploit, 10));
}

export const levelOf = (score: number): Level =>
  score >= 9
    ? "critical"
    : score >= 7
      ? "high"
      : score >= 4
        ? "moderate"
        : score > 0
          ? "low"
          : "unknown";

/** The severity of one OSV record: the CVSS 3 score when it has a vector, else the database's own label. */
export function severityOf(record: { severity?: unknown; database_specific?: unknown }): {
  level: Level;
  score: number | undefined;
} {
  const list = Array.isArray(record.severity) ? record.severity : [];
  for (const entry of list) {
    const score = typeof entry?.score === "string" ? cvss3(entry.score) : undefined;
    if (score !== undefined) return { level: levelOf(score), score };
  }
  const given = (record.database_specific as { severity?: unknown } | null)?.severity;
  const label = typeof given === "string" ? given.toLowerCase() : "";
  const level =
    label === "medium"
      ? "moderate"
      : (LEVELS as readonly string[]).includes(label)
        ? (label as Level)
        : "unknown";
  return { level, score: undefined };
}
