export interface JournalSubmissionPageRow {
  readonly submissionId: string;
  readonly admissionSequence: string;
  readonly recovery: "pending" | "outcome-unknown" | "completed" | "terminal";
}

export function parseJournalSubmissionPageRows(
  value: unknown,
): readonly JournalSubmissionPageRow[] | undefined {
  if (!Array.isArray(value) || value.length > 64) return undefined;
  const rows: JournalSubmissionPageRow[] = [];
  const seen = new Set<string>();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const identifier = (item: unknown): item is string =>
    typeof item === "string" &&
    item.length > 0 &&
    item.length <= 256 &&
    !item.includes("\0") &&
    decoder.decode(encoder.encode(item)) === item;

  for (const candidate of value) {
    if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate))
      return undefined;
    const row = candidate as Record<string, unknown>;
    const previous = rows.at(-1);
    if (
      Object.keys(row).length !== 3 ||
      !["submissionId", "admissionSequence", "recovery"].every((key) => Object.hasOwn(row, key)) ||
      !identifier(row["submissionId"]) ||
      typeof row["admissionSequence"] !== "string" ||
      !/^[1-9][0-9]{0,127}$/u.test(row["admissionSequence"]) ||
      !["pending", "outcome-unknown", "completed", "terminal"].includes(
        row["recovery"] as string,
      ) ||
      seen.has(row["submissionId"]) ||
      (previous !== undefined &&
        BigInt(row["admissionSequence"]) >= BigInt(previous.admissionSequence))
    )
      return undefined;
    seen.add(row["submissionId"]);
    rows.push(
      Object.freeze({
        submissionId: row["submissionId"],
        admissionSequence: row["admissionSequence"],
        recovery: row["recovery"] as JournalSubmissionPageRow["recovery"],
      }),
    );
  }
  return Object.freeze(rows);
}
