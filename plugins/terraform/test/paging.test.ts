import { afterEach, expect, it } from "vitest";
import { app, bigShow, cleanup, project } from "./helpers.ts";

afterEach(cleanup);

const big = () => project({ "show.json": bigShow(120) });

it("a large plan is read whole, counted whole, and listed one page at a time", async () => {
  const box = big();
  const on = app(box);
  const first = await on.call("tf.plan");
  expect(first.status).toBe("ok");
  // 12 destroys and 108 creates: the counts are the whole plan's, the rows one page.
  expect([first.create, first.delete]).toEqual([108, 12]);
  expect(first.rows).toHaveLength(25);
  expect(first.summary).toContain("Page 1 of 5");
  expect(first.text).toContain("aws_s3_bucket.b0");
  expect(first.text).not.toContain("aws_s3_bucket.b50");
  expect(first.text.length).toBeLessThan(60000);

  const third = await on.call("tf.plan.summary", { digest: first.digest, page: 3 });
  expect(third.rows[0]?.[1]).toBe("aws_s3_bucket.b50");
  expect(third.rows[0]?.[0]).toBe("to destroy");
  expect(third.summary).toContain("Page 3 of 5");
  expect([third.create, third.delete]).toEqual([108, 12]);
  const last = await on.call("tf.plan.summary", { digest: first.digest, page: 99 });
  expect(last.summary).toContain("Page 5 of 5");
  expect(last.rows).toHaveLength(20);
});

it("summarising a saved plan only reads it, and pageRows sets the page size", async () => {
  const box = big();
  const on = app(box, { pageRows: 50 });
  const { digest } = await on.call("tf.plan");
  const before = box.calls().length;
  const page = await on.call("tf.plan.summary", { digest });
  expect(page.rows).toHaveLength(50);
  expect(page.summary).toContain("Page 1 of 3");
  expect(
    box
      .calls()
      .slice(before)
      .map((line) => line.split("|")[4]),
  ).toEqual(["show"]);
  expect((await on.call("tf.plan.summary", { digest: "0".repeat(32) })).text).toContain(
    "no saved plan",
  );
  expect((await on.call("tf.plan.summary", { digest, page: 0 })).refused).toBe(true);
  expect((await on.call("tf.plan.summary", { digest: "nope" })).refused).toBe(true);
  expect(box.applies()).toEqual([]);
});

it("a small plan is one page and says nothing about pages; a no-change plan has none to page", async () => {
  const box = project();
  const on = app(box);
  const plan = await on.call("tf.plan");
  expect(plan.summary).not.toContain("Page");
  expect((await on.call("tf.plan.summary", { digest: plan.digest })).rows).toEqual(plan.rows);
  const none = await app(project({ "infra/NOCHANGE": "" })).call("tf.plan");
  expect(none).toMatchObject({ digest: "", rows: [], create: 0, delete: 0 });
});

it("the panel pages through a large plan with Previous and Next", async () => {
  const on = app(big(), { panelRows: 10 });
  await on.planned();
  await on.command();
  expect(on.tableRows()).toHaveLength(10);
  expect(on.buttons()).toContain("page:next");
  expect(on.buttons()).not.toContain("page:prev");
  await on.press("page:next");
  expect(on.tableRows()[0]?.[1]).toBe("aws_s3_bucket.b10");
  expect(on.buttons()).toEqual(expect.arrayContaining(["page:prev", "page:next"]));
  expect(on.buttons()).toContain("select:10");
  for (let at = 0; at < 20; at++) await on.press("page:next");
  expect(on.tableRows()).toHaveLength(10);
  expect(on.buttons()).not.toContain("page:next");
  expect(on.badges().filter((badge) => badge.endsWith("|danger"))).toHaveLength(7);
});
