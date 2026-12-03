import { expect, it } from "vitest";
import { turnRoleFor } from "../../../../packages/runtime/src/profiles/model-roles.ts";

const base = {
  submitted: undefined,
  asked: undefined,
  images: false,
  visionBound: true,
  askedReadsImages: () => false,
} as const;

it("a plan turn with images keeps the bound vision role unless the plan model reads images", () => {
  expect(turnRoleFor({ ...base, asked: "plan", images: true })).toBe("vision");
  expect(turnRoleFor({ ...base, asked: "plan", images: true, askedReadsImages: () => true })).toBe(
    "plan",
  );
  // Control: no vision binding means nothing to keep; no images means the asked role stands.
  expect(turnRoleFor({ ...base, asked: "plan", images: true, visionBound: false })).toBe("plan");
  expect(turnRoleFor({ ...base, asked: "plan" })).toBe("plan");
});

it("an image turn with no asked role uses vision; a package's own role always wins", () => {
  expect(turnRoleFor({ ...base, images: true })).toBe("vision");
  expect(turnRoleFor(base)).toBeUndefined();
  expect(turnRoleFor({ ...base, submitted: "task", asked: "plan", images: true })).toBe("task");
});
