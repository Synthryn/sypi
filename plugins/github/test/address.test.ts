import { expect, it } from "vitest";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { TOKEN_SETTINGS } from "./harness.ts";
import { harness } from "./use.ts";
import { routes } from "./routes.ts";

const read = async (path: string, query = "", settings?: Record<string, unknown>) =>
  ((await harness({ settings }).invoke("address", { path, query })) as { text: string }).text;

it("is a read-only tool, so the host reads it through the package's consent", () => {
  const tool = manifest.tools.find((entry) => entry.contributionId === "address");
  expect(tool?.consent).toMatchObject({ capability: "tool.invoke", readOnly: true });
});

it("reads a pull request, its diff and an issue as text", async () => {
  expect(await read("acme/app/pulls/7")).toContain("#7");
  expect(await read("acme/app/issues/9")).toContain("#9");
});

it("lists pull requests and issues, with the state and limit from the query", async () => {
  expect(await read("acme/app/pulls", "state=open&limit=10")).toContain("Rework the cache");
  expect(await read("acme/app/issues", "state=open&limit=10")).toContain("Login redirect loops");
});

it("refuses a path that names no issue or pull request", async () => {
  await expect(read("acme/app/releases")).rejects.toThrow(/@github\/<owner>/);
  await expect(read("acme/app/issues/9/diff")).rejects.toThrow(/@github\/<owner>/);
  await expect(read("acme/app/pulls/x")).rejects.toThrow(/@github\/<owner>/);
});

it("with a token, reads only through the configured read destination", async () => {
  await expect(read("acme/app/pulls/7", "", { auth: "token" })).rejects.toThrow(
    /needs baseUrl and read/u,
  );
  expect(await read("acme/app/pulls/7", "", TOKEN_SETTINGS)).toContain("#7");
});

it("lists the files of a pull request's diff, then reads the whole diff or one file", async () => {
  const files = await read("acme/app/pulls/7/diff");
  expect(files).toContain("2 files changed in #7: +4 −1");
  expect(files).toContain("1 | src/cache.ts | 3 | 0");
  expect(files).toContain("2 | README.md | 1 | 1");
  const all = await read("acme/app/pulls/7/diff/all");
  expect(all).toContain("+export class Cache {");
  expect(all).toContain("-Old title");
  const second = await read("acme/app/pulls/7/diff/2");
  expect(second).toContain("README.md (2 of 2)");
  expect(second).toContain("-Old title");
  expect(second).not.toContain("class Cache");
  expect(await read("acme/app/pulls/7/diff/1")).toContain("class Cache");
});

it("refuses a diff file number outside the diff, naming the valid range", async () => {
  await expect(read("acme/app/pulls/7/diff/3")).rejects.toThrow(/1 to 2/);
  await expect(read("acme/app/pulls/7/diff/0")).rejects.toThrow(/1 to 2/);
  await expect(read("acme/app/pulls/7/diff/x")).rejects.toThrow(/1 to 2/);
});

it("narrows lists by author and label", async () => {
  const mine = await read("acme/app/pulls", "author=carol");
  expect(mine).toContain("Rework the cache");
  expect(mine).not.toContain("Fix login redirect");
  expect(await read("acme/app/pulls", "state=closed&label=bug")).toContain("Fix login redirect");
  expect(await read("acme/app/issues", "label=bug&author=dave")).toContain("Login redirect loops");
});

it("refuses an author that would add search qualifiers, and still takes a plain one", async () => {
  await expect(read("acme/app/pulls", "author=carol%20is:closed")).rejects.toThrow(/author/);
  await expect(read("acme/app/issues", "author=dave:x")).rejects.toThrow(/author/);
  expect(await read("acme/app/pulls", "author=carol")).toContain("Rework the cache");
});

it("leaves out comments when asked, and asks GitHub for none", async () => {
  const quiet = harness();
  const text = async (path: string, query: string) =>
    ((await quiet.invoke("address", { path, query })) as { text: string }).text;
  await text("acme/app/pulls/7", "comments=0");
  await text("acme/app/issues/9", "comments=0");
  const asked = quiet.ghCalls().map((call) => call.endpoint);
  expect(asked.some((endpoint) => endpoint?.includes("/comments"))).toBe(false);
  await text("acme/app/issues/9", "");
  expect(quiet.ghCalls().some((call) => call.endpoint?.includes("/issues/9/comments"))).toBe(true);
});

it("lists the views for bare @github and for a repository, and infers this checkout's", async () => {
  expect(await read("")).toContain("@github/acme/app/pulls/<n>/diff");
  expect(await read("acme/app")).toContain("GitHub addresses for acme/app");
  expect(await read("pulls/7")).toContain("#7");
  expect(await read("pulls", "state=open&limit=10")).toContain("Rework the cache");
});

const lonely = (path: string) =>
  harness({ git: undefined }).invoke("address", { path, query: "" }) as Promise<{ text: string }>;

it("without a known repository, a bare view says to name one while the bare listing still answers", async () => {
  expect((await lonely("")).text).toContain("@github/<owner>/<repo>");
  await expect(lonely("pulls/7")).rejects.toThrow(/No repository/);
});

it("lists this checkout's repository views for completion and container search", async () => {
  const listed = (await harness({}).invoke("address-list", { path: "", query: "" })) as {
    entries: { path: string }[];
  };
  expect(listed.entries.map((entry) => entry.path)).toEqual(["acme/app/issues", "acme/app/pulls"]);
  const none = (await harness({ git: undefined }).invoke("address-list", {
    path: "",
    query: "",
  })) as { entries: unknown[] };
  expect(none.entries).toEqual([]);
});

it("pages a pull request diff larger than one host string and rebuilds it exactly", async () => {
  const body = `diff --git a/big.txt b/big.txt\n@@ -1 +1,3000 @@\n${Array.from({ length: 3000 }, (_, i) => `+row ${i} é€`).join("\n")}\n`;
  const big = harness({
    routes: { ...routes, "GET /repos/acme/app/pulls/7 diff": { status: 200, body } },
  });
  const page = async (query: string) =>
    (
      (await big.invoke("address", { path: "acme/app/pulls/7/diff/all", query })) as {
        text: string;
      }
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
    query = `limit=5&offset=${cut[1]}`;
  }
  expect(pages).toBeGreaterThan(1);
  expect(rebuilt).toBe(body);
  await expect(page("offset=99999999")).rejects.toThrow(/past the end/u);
});
