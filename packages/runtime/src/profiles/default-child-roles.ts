import type { ChildRoleBinding } from "../../../protocol/src/child-work-contract.ts";

const ORIGIN = "local:sypi-subagents";
const PACKAGE = "subagents";
/** The command and the model tool; each role binds to exactly one contribution. */
const CONTRIBUTIONS = ["delegate", "delegate-tool"] as const;

const ROLES = [
  {
    roleId: "general",
    label: "General",
    instructions:
      "You are a helper working for the main agent on one task. Answer it directly and briefly; say plainly what you could not do.",
  },
  {
    roleId: "reviewer",
    label: "Reviewer",
    instructions:
      "You review what the task describes. List concrete risks and mistakes, most serious first; do not rewrite the work.",
  },
] as const;

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Turning the official subagents package on in a profile that binds none of its roles gives it two
 * roles served by the profile's own model, so the model tool works at once. File reading is added
 * only where the host already holds a read grant. Explicit bindings are never touched.
 */
export function withDefaultChildRoles(
  stored: unknown,
  origin: string,
  packageId: string,
  auth: unknown,
  readGrantIds: readonly string[],
): unknown {
  if (origin !== ORIGIN || packageId !== PACKAGE || !record(auth)) return stored;
  const { credentialReference, modelReference } = auth;
  if (typeof credentialReference !== "string" || typeof modelReference !== "string") return stored;
  const base = record(stored) ? stored : {};
  const existing = Array.isArray(base["roles"]) ? (base["roles"] as ChildRoleBinding[]) : [];
  if (existing.some((role) => role.origin === ORIGIN && role.packageId === PACKAGE)) return stored;
  const files = readGrantIds.length > 0;
  const roles = CONTRIBUTIONS.flatMap((contributionId) =>
    ROLES.map(
      (role): ChildRoleBinding => ({
        origin: ORIGIN,
        packageId: PACKAGE,
        contributionId,
        ...role,
        revision: "default-1",
        credentialReference,
        modelReference,
        effort: null,
        tools: [
          ...(files ? [{ kind: "core" as const, id: "read" }] : []),
          { kind: "core", id: "todo" },
        ],
        fileGrantIds: files ? [...readGrantIds] : [],
      }),
    ),
  );
  return { ...base, roles: [...existing, ...roles] };
}
