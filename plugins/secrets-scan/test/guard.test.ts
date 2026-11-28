import { afterEach, describe, expect, it } from "vitest";
import { app, cleanup, commit, project, write } from "./helpers.ts";
import { EVERY_SECRET, PLANTED } from "./fixtures.ts";

afterEach(cleanup);

const clean = () => {
  const root = project({ "a.ts": "const a = 1;\n" }, ["a.ts"]);
  commit(root, "init");
  return root;
};

describe("settle guard", () => {
  it("does nothing unless guardOnSettle is on", async () => {
    const root = clean();
    write(root, { "new.ts": `K=${PLANTED["github-token"]}\n` });
    expect(await app(root).settle()).toEqual({ decision: "settle" });
  });

  it("asks the agent to remove a secret it just wrote, with masks only, and warns once", async () => {
    const root = clean();
    const view = app(root, { guardOnSettle: true });
    expect(await view.settle()).toEqual({ decision: "settle" });
    write(root, { "new.ts": `\nK=${PLANTED["github-token"]}\n`, "a.ts": "const a = 2;\n" });
    const out = await view.settle();
    expect(out).toMatchObject({ decision: "continue" });
    const text = JSON.stringify(out);
    expect(text).toContain("new.ts:2");
    expect(text).toContain("GitHub token ****** (40 chars)");
    for (const piece of EVERY_SECRET) expect(text).not.toContain(piece);
    expect(await view.settle()).toEqual({ decision: "settle" });
  });

  it("ignores committed secrets, allowlisted ones and other sessions' nothing", async () => {
    const root = project({ "old.ts": `K=${PLANTED["aws-access-key"]}\n` }, ["old.ts"]);
    commit(root, "old");
    expect(await app(root, { guardOnSettle: true }).settle()).toEqual({ decision: "settle" });
  });

  it("guardMaxFindings caps the list and says how many more", async () => {
    const root = clean();
    write(root, {
      "n.ts": [PLANTED["github-token"], PLANTED["aws-access-key"], PLANTED["stripe-live-key"]]
        .map((s, at) => `K${at}=${s}`)
        .join("\n"),
    });
    const out = await app(root, { guardOnSettle: true, guardMaxFindings: 1 }).settle();
    expect(JSON.stringify(out)).toContain("...and 2 more.");
  });

  it("does nothing outside git", async () => {
    const root = project({ "n.ts": `K=${PLANTED["github-token"]}\n` });
    expect(await app(root, { guardOnSettle: true }).settle()).toEqual({ decision: "settle" });
  });
});
