import type { ExtensionReview } from "../runtime/extensions.ts";

/** What a review found, printed before anything is installed. */
export function reviewText({ details, fetch }: ExtensionReview): string {
  const { permissions } = details;
  return [
    `${details.id} ${details.version}: ${details.name}`,
    ...[
      details.trust,
      fetch === undefined ? undefined : `digest ${fetch.sha256}`,
      permissions.mode === "required"
        ? `permissions: ${permissions.capabilities.join(", ") || "none"}`
        : "permissions: those of the session's profile",
      details.program === undefined ? undefined : `runs: ${details.program}`,
      ...(details.machineUse ?? []),
    ]
      .filter((line) => line !== undefined)
      .map((line) => `  ${line}`),
  ].join("\n");
}
