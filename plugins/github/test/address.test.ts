import { expect, it } from "vitest";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { TOKEN_SETTINGS } from "./harness.ts";
import { harness } from "./use.ts";

const read = async (path: string, query = "", settings?: Record<string, unknown>) =>
  ((await harness({ settings }).invoke("address", { path, query })) as { text: string }).text;

it("is a read-only tool, so the host reads it through the package's consent", () => {
  const tool = manifest.tools.find((entry) => entry.contributionId === "address");
  expect(tool?.consent).toMatchObject({ capability: "tool.invoke", readOnly: true });
});

it("reads a pull request, its diff and an issue as text", async () => {
  expect(await read("acme/app/pulls/7")).toContain("#7");
  expect(await read("acme/app/pulls/7/diff")).toContain("diff --git");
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
