import { expect, it } from "vitest";
import { DIFFS } from "./fixtures.ts";
import { createHarness, P, SETTINGS } from "./harness.ts";

const read = async (
  path: string,
  query = "",
  settings: Record<string, unknown> | null = SETTINGS,
) =>
  ((await createHarness({ settings }).invoke("address", { path, query })) as { text: string }).text;
const mine = "acme/web";

it("reads a merge request, an issue and a pipeline as text", async () => {
  expect(await read(`${mine}/merge_requests/12`)).toContain("!12 Add the login page");
  expect(await read(`${mine}/issues/7`)).toContain("#7");
  expect(await read(`${mine}/pipelines/9001`)).toContain("Pipeline 9001");
});

it("lists with the state from the query", async () => {
  const merged = await read(`${mine}/merge_requests`, "state=merged&limit=5");
  expect(merged).toContain("!9");
  expect(merged).not.toContain("!12");
  expect(await read(`${mine}/issues`, "state=closed")).toContain("Old typo");
});

it("refuses a path that names no merge request, issue or pipeline", async () => {
  await expect(read(`${mine}/wiki`)).rejects.toThrow(/@gitlab\/<group>/);
  await expect(read(`${mine}/issues/7/notes`)).rejects.toThrow(/@gitlab\/<group>/);
});

it("is refused while GitLab is not connected", async () => {
  await expect(read(`${mine}/issues/7`, "", null)).rejects.toThrow(
    /not connected|Connect|set up/iu,
  );
});

it("lists the files of a merge request's diff, then reads the whole diff or one file", async () => {
  const files = await read(`${mine}/merge_requests/12/diff`);
  expect(files).toContain("3 files changed in !12: +6 −3");
  expect(files).toContain("1 | src/login.ts | 3 | 1");
  expect(files).toContain("3 | README.md | 2 | 2");
  const all = await read(`${mine}/merge_requests/12/diff/all`);
  expect(all).toContain("diff --git a/src/form.ts b/src/form.ts");
  expect(all).toContain("+++ b/README.md");
  expect(all).toContain("-y");
  const second = await read(`${mine}/merge_requests/12/diff/2`);
  expect(second).toContain("src/form.ts (2 of 3)");
  expect(second).toContain("+d");
  expect(second).not.toContain("src/login.ts");
});

it("refuses a diff file number outside the diff, and a diff of an issue", async () => {
  await expect(read(`${mine}/merge_requests/12/diff/4`)).rejects.toThrow(/1 to 3/);
  await expect(read(`${mine}/merge_requests/12/diff/0`)).rejects.toThrow(/1 to 3/);
  await expect(read(`${mine}/issues/7/diff`)).rejects.toThrow(/@gitlab\/<group>/);
});

it("leaves out comments when asked, and asks GitLab for none", async () => {
  const asking = createHarness({ settings: SETTINGS });
  const text = async (path: string, query: string) =>
    ((await asking.invoke("address", { path, query })) as { text: string }).text;
  expect(await text(`${mine}/merge_requests/12`, "")).toContain("Looks good to me");
  expect(await text(`${mine}/merge_requests/12`, "comments=0")).not.toContain("Looks good to me");
  const notes = asking.sent.filter((call) => call.call.endsWith("/notes"));
  expect(notes).toHaveLength(1);
});

it("narrows merge request and issue lists by author and label, and refuses them for pipelines", async () => {
  const asking = createHarness({ settings: SETTINGS });
  await asking.invoke("address", {
    path: `${mine}/merge_requests`,
    query: "author=ana&label=needs%20review",
  });
  const [mr] = asking.sent.filter((call) => call.call.endsWith("/merge_requests"));
  expect(mr?.query.get("author_username")).toBe("ana");
  expect(mr?.query.get("labels")).toBe("needs review");
  await asking.invoke("address", { path: `${mine}/issues`, query: "label=bug" });
  const [issue] = asking.sent.filter((call) => call.call.endsWith("/issues"));
  expect(issue?.query.get("labels")).toBe("bug");
  expect(issue?.query.has("author_username")).toBe(false);
  await expect(
    asking.invoke("address", { path: `${mine}/pipelines`, query: "author=ana" }),
  ).rejects.toThrow(/not pipelines/);
  await expect(
    asking.invoke("address", { path: `${mine}/issues`, query: "author=a%26state%3Dall" }),
  ).rejects.toThrow(/username/);
});

it("lists the views for bare @gitlab", async () => {
  expect(await read("")).toContain("merge_requests/<n>/diff");
});

it("lists the project's views for completion and container search", async () => {
  const listed = (await createHarness({ settings: { ...SETTINGS, project: "acme/web" } }).invoke(
    "address-list",
    { path: "", query: "" },
  )) as { entries: { path: string }[] };
  expect(listed.entries.map((entry) => entry.path)).toEqual([
    "acme/web/merge_requests",
    "acme/web/issues",
    "acme/web/pipelines",
  ]);
});

it("pages a merge request diff larger than one host string and loses no line", async () => {
  const diff = `@@ -1 +1,3000 @@\n${Array.from({ length: 3000 }, (_, i) => `+row ${i} é€`).join("\n")}\n`;
  const big = createHarness({
    settings: SETTINGS,
    routes: { [`GET ${P}/merge_requests/12/diffs`]: { body: [{ ...DIFFS[0], diff }] } },
  });
  const page = async (query: string) =>
    (
      (await big.invoke("address", {
        path: `${mine}/merge_requests/12/diff/all`,
        query,
      })) as { text: string }
    ).text;
  let rebuilt = "";
  let query = "";
  let pages = 0;
  for (; ; pages++) {
    const text = await page(query);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(16_384);
    const cut = /\n\[reply cut: bytes \d+-\d+ of \d+; continue with \?offset=(\d+)/u.exec(text);
    rebuilt += cut ? text.slice(0, cut.index) : text;
    if (!cut) break;
    query = `offset=${cut[1]}`;
  }
  expect(pages).toBeGreaterThan(1);
  expect(rebuilt.split("\n").filter((line) => line.startsWith("+row "))).toHaveLength(3000);
  await expect(page("offset=99999999")).rejects.toThrow(/past the end/u);
});
