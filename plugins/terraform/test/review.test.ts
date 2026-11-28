import { expect, it } from "vitest";
import { DEFAULTS, configuration } from "../src/config.ts";
import { diffText, maskLines, review, reviewText } from "../src/review.ts";
import { SHOW } from "./helpers.ts";

it("counts each kind of change, folds delete+create into replace and skips no-ops and reads", () => {
  const found = review(SHOW, DEFAULTS);
  expect(found.counts).toEqual({ create: 1, update: 1, delete: 1, replace: 1 });
  expect(found.changes.map((c) => [c.address, c.action])).toEqual([
    ["aws_instance.web", "update"],
    ["aws_s3_bucket.logs", "create"],
    ["aws_db_instance.old", "delete"],
    ["aws_lb.main", "replace"],
  ]);
  expect(found.outputs).toBe(1);
});

it("an update lists only what differs; sensitive and secret-named values are hidden", () => {
  const web = review(SHOW, DEFAULTS).changes[0];
  expect(web?.attributes.map((a) => [a.path, a.before, a.after])).toEqual([
    ["admin_password", "(hidden)", "(hidden)"],
    ["ami", '"ami-1"', '"ami-2"'],
    ["db_url", "(sensitive)", "(sensitive)"],
  ]);
  const text = reviewText(review(SHOW, DEFAULTS), DEFAULTS);
  expect(text).not.toMatch(/hunter|pg:\/\//u);
});

it("a create shows what will be set, unknown values as known after apply, and skips nulls", () => {
  const bucket = review(SHOW, DEFAULTS).changes[1];
  expect(bucket?.attributes.map((a) => [a.path, a.after])).toEqual([
    ["arn", "(known after apply)"],
    ["bucket", '"logs-1"'],
    ["tags.team", '"core"'],
  ]);
});

it("a replace marks the attribute that forces it", () => {
  const lb = review(SHOW, DEFAULTS).changes[3];
  expect(lb?.attributes).toEqual([
    { path: "name", before: '"lb-a"', after: '"lb-b"', forcesReplacement: true },
  ]);
  expect(reviewText(review(SHOW, DEFAULTS), DEFAULTS)).toContain(
    'name: "lb-a" -> "lb-b"  # forces replacement',
  );
});

it("the settings decide which names are hidden and how long a value shows", () => {
  const none = configuration({ maskAttributes: "" });
  expect(reviewText(review(SHOW, none), none)).toContain('admin_password: "hunter2" -> "hunter3"');
  const short = configuration({ valueChars: 10, actionLabels: { update: "modify" } });
  const text = reviewText(review(SHOW, short), short, 1);
  expect(text).toContain("(modify)");
  expect(text).toContain("more resources");
});

it("the diff of one resource is a unified-diff body", () => {
  const lb = review(SHOW, DEFAULTS).changes[3];
  expect(lb && diffText(lb, 5)).toBe('-name = "lb-a"\n+name = "lb-b"');
});

it("maskLines hides secret-named assignments in state text only", () => {
  expect(maskLines('    id       = "db-1"\n    password = "hunter2"', DEFAULTS)).toBe(
    '    id       = "db-1"\n    password = (hidden)',
  );
});
