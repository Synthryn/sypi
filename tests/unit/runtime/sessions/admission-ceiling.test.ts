import { expect, it } from "vitest";
import {
  allowsUnattendedPackage,
  isUnattendedRuns,
  type UnattendedRuns,
} from "../../../../packages/runtime/src/profiles/unattended.ts";
import {
  isReadOnlySubmission,
  unattendedGrantIds,
} from "../../../../packages/runtime/src/sessions/admission-ceiling.ts";

type Admitted = Parameters<typeof isReadOnlySubmission>[0];

/** The slice of an admitted submission the ceiling reads: its persisted ceiling and admitted profile. */
function admitted(ceiling: string | undefined, setting: unknown, grants = true): Admitted {
  return {
    grantAuthority: grants ? {} : undefined,
    admission: {
      receipt: {
        queue: {
          enqueue: { references: ceiling === undefined ? {} : { admissionCeiling: ceiling } },
        },
      },
      profile: {
        profile: {
          sections: {
            pluginConfiguration: {
              values: setting === undefined ? {} : { hostUnattended: setting },
            },
          },
        },
      },
    },
  } as unknown as Admitted;
}

const PRE_APPROVED: UnattendedRuns = { mode: "pre-approved", grantIds: ["g1", "g2"] };

it("an unattended run is read-only by default and pre-approved only as its admitted profile says", () => {
  const none = admitted("unattended", undefined);
  expect(isReadOnlySubmission(none)).toBe(true);
  expect(unattendedGrantIds(none.admission, true)).toBeUndefined();

  const approved = admitted("unattended", PRE_APPROVED);
  expect(isReadOnlySubmission(approved)).toBe(false);
  expect([...(unattendedGrantIds(approved.admission, true) ?? [])]).toEqual(["g1", "g2"]);

  // Nothing to pre-approve without a grant service, and a damaged setting never widens.
  expect(isReadOnlySubmission(admitted("unattended", PRE_APPROVED, false))).toBe(true);
  expect(isReadOnlySubmission(admitted("unattended", { mode: "pre-approved" }))).toBe(true);
});

it("a plain read-only request never follows the pre-approved setting", () => {
  const plain = admitted("read-only", PRE_APPROVED);
  expect(isReadOnlySubmission(plain)).toBe(true);
  expect(unattendedGrantIds(plain.admission, true)).toBeUndefined();
  expect(isReadOnlySubmission(admitted(undefined, PRE_APPROVED))).toBe(false);
});

it("the stored setting accepts only the exact shape", () => {
  expect(isUnattendedRuns(PRE_APPROVED)).toBe(true);
  expect(isUnattendedRuns({ ...PRE_APPROVED, extra: true })).toBe(false);
  expect(isUnattendedRuns({ mode: "write-anything", grantIds: [] })).toBe(false);
  expect(isUnattendedRuns({ mode: "pre-approved", grantIds: ["a", "a"] })).toBe(false);
});

it("only a package the person listed may wake an unattended run", () => {
  const runs: UnattendedRuns = { ...PRE_APPROVED, packages: ["local:sypi-scheduler/scheduler"] };
  expect(isUnattendedRuns(runs)).toBe(true);
  expect(allowsUnattendedPackage(runs, "local:sypi-scheduler", "scheduler")).toBe(true);
  expect(allowsUnattendedPackage(runs, "local:other", "scheduler")).toBe(false);
  expect(allowsUnattendedPackage(runs, "local:sypi-scheduler", "heartbeat")).toBe(false);
  // Settings saved before the list existed, and an unlisted package, stay read-only.
  expect(allowsUnattendedPackage(PRE_APPROVED, "local:sypi-scheduler", "scheduler")).toBe(false);
  expect(isUnattendedRuns({ ...PRE_APPROVED, packages: "scheduler" })).toBe(false);
});
