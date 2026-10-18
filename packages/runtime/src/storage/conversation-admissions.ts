export interface ConversationAdmission {
  readonly submissionId: string;
  readonly profileId: string;
  readonly admissionSequence: string;
  readonly completion: "completed" | "incomplete";
}

export interface ConversationAdmissionPage {
  readonly admissions: readonly ConversationAdmission[];
  readonly cursor: string;
  readonly nextCursor: string | undefined;
}

export function parseConversationAdmissions(
  value: unknown,
): readonly ConversationAdmission[] | undefined {
  if (!Array.isArray(value) || value.length > 32) return undefined;
  const rows: ConversationAdmission[] = [];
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
    const keys = ["submissionId", "profileId", "admissionSequence", "completion"];
    if (
      Object.keys(row).length !== 4 ||
      !keys.every((key) => Object.hasOwn(row, key)) ||
      !identifier(row["submissionId"]) ||
      !identifier(row["profileId"]) ||
      typeof row["admissionSequence"] !== "string" ||
      !/^[1-9][0-9]{0,127}$/u.test(row["admissionSequence"]) ||
      (row["completion"] !== "completed" && row["completion"] !== "incomplete") ||
      seen.has(row["submissionId"]) ||
      (previous !== undefined &&
        BigInt(row["admissionSequence"]) >= BigInt(previous.admissionSequence))
    )
      return undefined;
    seen.add(row["submissionId"]);
    rows.push(
      Object.freeze({
        submissionId: row["submissionId"],
        profileId: row["profileId"],
        admissionSequence: row["admissionSequence"],
        completion: row["completion"],
      }),
    );
  }
  return Object.freeze(rows);
}
