import { expect, it } from "vitest";
import { createHarness, SETTINGS } from "./harness.ts";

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
